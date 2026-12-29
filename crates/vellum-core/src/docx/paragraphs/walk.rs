//! Reads what a paragraph holds, in order: text, fields, links and notes (#1702, #2658, #2862).

use crate::docx::hansi::{build_run_style, push_split_runs};
use crate::docx::math::parse_omml_runs;
use crate::docx::paragraphs::fields::{Field, hyperlink_target, link_target, page_field_token};
use crate::docx::paragraphs::{DocxParaEnv, child_body};
use crate::docx::run_effects::DocxDirectionOverride;
use crate::docx::styles::{DocxStyleDef, fit_width, merge_char_style, parse_rpr_style, w_attr};
use crate::docx::types::{DocxBlock, DocxRun, DocxRunStyle};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::{Tag, tags};
use crate::xml_stream::attr_value;

const MAX_LINK_BYTES: usize = 2048;
const MAX_TOOLTIP_CHARS: usize = 1024;

pub(super) enum Segment {
    Runs(Vec<DocxRun>),
    PageBreak,
}

/// The run being read: its style and the fonts of its other scripts.
pub(super) struct RunStyle {
    pub style: DocxRunStyle,
    pub h_ansi: Option<String>,
    pub east_asia: Option<String>,
    pub lang: String,
}

pub(super) struct Walker<'w, 'e> {
    pub env: &'w mut DocxParaEnv<'e>,
    pub def: &'w DocxStyleDef,
    pub segments: Vec<Segment>,
    /// Drawings that stand on their own, and whether a page break came before them.
    pub extras: Vec<(bool, DocxBlock)>,
    /// Bookmarks that no run has taken yet.
    pub bookmarks: Vec<String>,
    /// The `w:hyperlink` or `w:fldSimple` around the run.
    pub link: Option<String>,
    pub fields: Vec<Field>,
    pub tooltip: Option<String>,
    pub bdo: Option<DocxDirectionOverride>,
    bdo_count: usize,
    pub text: String,
    pub decode_budget: usize,
}

/// The end of the element that starts at `start`.
pub(super) fn element_end(xml: &str, start: usize, name: &str) -> usize {
    let mut depth = 0usize;
    for (_, tag) in tags(&xml[start..]) {
        if tag.name != name {
            continue;
        }
        if tag.closing {
            depth = depth.saturating_sub(1);
        } else if !tag.self_closing {
            depth += 1;
        }
        if depth == 0 {
            return start + tag.end;
        }
    }
    xml.len()
}

impl<'w, 'e> Walker<'w, 'e> {
    pub fn new(env: &'w mut DocxParaEnv<'e>, def: &'w DocxStyleDef) -> Self {
        Self {
            env,
            def,
            segments: Vec::new(),
            extras: Vec::new(),
            bookmarks: Vec::new(),
            link: None,
            fields: Vec::new(),
            tooltip: None,
            bdo: None,
            bdo_count: 0,
            text: String::new(),
            decode_budget: 0,
        }
    }

    pub fn warn(&mut self, msg: String) {
        if !self.env.warnings.contains(&msg) {
            self.env.warnings.push(msg);
        }
    }

    /// Counts one more run; past the limit the rest of the text is left out.
    pub fn may_add(&mut self) -> bool {
        if *self.env.run_count < self.env.max_runs {
            *self.env.run_count += 1;
            return true;
        }
        let max = self.env.max_runs;
        self.warn(format!(
            "DOCX exceeded text run limit ({max}) and truncated remaining runs."
        ));
        false
    }

    /// Adds a run with the bookmarks waiting for one.
    pub fn push(&mut self, mut run: DocxRun) {
        if !self.bookmarks.is_empty() {
            run.bookmarks = Some(std::mem::take(&mut self.bookmarks));
        }
        if run.hyperlink.is_some() && run.hyperlink == self.link {
            run.tooltip.clone_from(&self.tooltip);
        }
        if let Some(Segment::Runs(runs)) = self.segments.last_mut() {
            runs.push(run);
        } else {
            self.segments.push(Segment::Runs(vec![run]));
        }
    }

    pub fn active_link(&self) -> Option<String> {
        let mut results = self.fields.iter().rev().filter(|f| f.in_result);
        self.link
            .clone()
            .or_else(|| results.find_map(|f| f.href.clone()))
    }

    pub fn checked_link(&mut self, link: Option<String>) -> Option<String> {
        let link = link?;
        if link.len() <= MAX_LINK_BYTES {
            return Some(link);
        }
        self.warn(format!(
            "DOCX hyperlink exceeded maximum length ({MAX_LINK_BYTES}) and was omitted."
        ));
        None
    }

    pub fn push_text(&mut self, text: &str, run: &RunStyle, style: &DocxRunStyle) {
        if text.is_empty() || !self.may_add() {
            return;
        }
        let hyperlink = self.active_link();
        let mut made = Vec::new();
        push_split_runs(
            &mut made,
            text,
            style,
            &style.font_family,
            run.h_ansi.as_deref(),
            run.east_asia.as_deref(),
            |text, style| DocxRun {
                text,
                style,
                hyperlink: hyperlink.clone(),
                ..DocxRun::default()
            },
        );
        for run in made {
            self.push(run);
        }
    }

    pub fn flush(&mut self, run: &RunStyle) {
        let text = std::mem::take(&mut self.text);
        self.push_text(&text, run, &run.style);
    }

    /// Keeps the characters a field shows; a saved result replaces the form settings.
    pub fn add_text(&mut self, text: &str) {
        // Before its separator a field holds only its instruction (#2629).
        if self.fields.iter().any(|field| !field.in_result) {
            return;
        }
        if let Some(field) = self.fields.last_mut() {
            if field.page_token.is_some() {
                field.saved.push_str(text);
                return;
            }
            if !text.is_empty() {
                field.fallback = None;
            }
        }
        self.text.push_str(text);
    }

    /// Walks the paragraph's elements; those it does not know are looked into.
    pub fn walk(&mut self, xml: &str) {
        let mut at = 0;
        while let Some((rel, tag)) = tags(&xml[at..]).next() {
            let start = at + rel;
            at += tag.end;
            if tag.closing {
                continue;
            }
            match tag.name {
                "w:bookmarkStart" => self.note_bookmark(tag.attrs),
                "w:subDoc" => {
                    let run = self.run_style("");
                    self.push_text("[Unsupported subdocument]", &run, &run.style);
                }
                "w:pPr" | "w:rPr" | "w:del" | "w:moveFrom" | "w:hyperlink" | "w:fldSimple"
                | "w:bdo" | "w:r" | "w:ruby" | "m:oMath" => {
                    at = element_end(xml, start, tag.name);
                    self.element(&tag, &xml[start..at]);
                }
                _ => {}
            }
        }
    }

    pub fn note_bookmark(&mut self, attrs: &str) {
        let name = attr_value(attrs, "w:name").filter(|name| !name.is_empty());
        self.bookmarks
            .extend(name.filter(|name| name.len() <= MAX_LINK_BYTES));
    }

    pub fn element(&mut self, tag: &Tag<'_>, full: &str) {
        match tag.name {
            "w:hyperlink" | "w:fldSimple" => {
                self.linked(tag.name == "w:fldSimple", tag.attrs, split_block(full).1);
            }
            "w:bdo" => {
                let direction = match w_attr(tag.attrs, "val") {
                    Some("rtl") => Some("rtl"),
                    Some("ltr") => Some("ltr"),
                    _ => None,
                };
                let outer = self.bdo.clone();
                if let Some(direction) = direction {
                    self.bdo_count += 1;
                    self.bdo = Some(DocxDirectionOverride {
                        direction,
                        group: self.bdo_count,
                    });
                }
                self.walk(split_block(full).1);
                self.bdo = outer;
            }
            "w:r" => self.run(split_block(full).1),
            "w:ruby" => self.run(full),
            "m:oMath" if self.may_add() => {
                for run in parse_omml_runs(full, self.def, &mut self.decode_budget) {
                    self.push(run);
                }
            }
            _ => {}
        }
    }

    pub fn linked(&mut self, simple: bool, attrs: &str, body: &str) {
        let mut link = None;
        let mut page = None;
        if simple {
            let instr = attr_value(attrs, "w:instr").unwrap_or_default();
            link = hyperlink_target(&instr);
            page = page_field_token(&instr);
        } else if let Some(target) = link_target(attrs, self.env.rels) {
            link = Some(target);
        }
        let tooltip = attr_value(attrs, "w:tooltip").and_then(|raw| {
            let text: String = raw.trim().chars().take(MAX_TOOLTIP_CHARS).collect();
            (!text.is_empty()).then_some(text)
        });
        let link = self.checked_link(link);
        let outer_link = std::mem::replace(&mut self.link, link);
        let outer_tip = std::mem::replace(&mut self.tooltip, tooltip);
        if page.is_some() {
            self.fields.push(Field {
                in_result: true,
                page_token: page,
                ..Field::default()
            });
            self.walk(body);
            let run = self.run_style(child_body(body, "rPr"));
            if let Some(field) = self.fields.pop() {
                self.page_number(&field, &run);
            }
        } else {
            self.walk(body);
        }
        self.link = outer_link;
        self.tooltip = outer_tip;
    }

    pub fn style_of(&self, def: &DocxStyleDef, rpr: &str) -> RunStyle {
        let mut style = build_run_style(def, None, self.bdo.clone());
        style.fit_width_pt = fit_width(rpr);
        // A complex-script run keeps its one font, and fitted text stays in one piece.
        let whole = def.complex_script == Some(true) || style.fit_width_pt.is_some();
        let slot = |font: &Option<String>| font.clone().filter(|_| !whole);
        let lang = tags(rpr)
            .find(|(_, tag)| tag.name == "w:lang")
            .and_then(|(_, tag)| attr_value(tag.attrs, "w:val"));
        RunStyle {
            h_ansi: slot(&def.h_ansi_font),
            east_asia: slot(&def.east_asia_font),
            lang: lang.unwrap_or_default(),
            style,
        }
    }

    pub fn merged(&self, rpr: &str) -> DocxStyleDef {
        let mut def = self.def.clone();
        merge_char_style(&mut def, rpr, self.env.styles);
        def.apply_rpr_over(&parse_rpr_style(rpr));
        def
    }

    pub fn run_style(&self, rpr: &str) -> RunStyle {
        self.style_of(&self.merged(rpr), rpr)
    }
}
