//! Reads the content of one run (#1702, #2629, #2743, #3419).

use crate::docx::hansi::make_note_ref_run;
use crate::docx::paragraphs::child_body;
use crate::docx::paragraphs::fields::{
    Field, has_custom_mark, page_field_token, shows_instruction,
};
use crate::docx::paragraphs::ruby::parse_ruby;
use crate::docx::paragraphs::walk::{RunStyle, Segment, Walker, element_end};
use crate::docx::styles::w_attr;
use crate::docx::types::{DocxRun, DocxRunStyle};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::tags;
use crate::xml_stream::{InvalidXmlCharPolicy, attr_value, decode_xml_entities};

/// What the decoder writes out with the tables of the renderers: `U+0001 kind … U+0002`.
/// Neither character can come from a document, as XML does not allow them.
fn token(kind: &str, value: &str) -> String {
    format!("\u{1}{kind}{value}\u{2}")
}

/// Elements of a run whose content is read together with their tag.
const RUN_ELEMENTS: [&str; 9] = [
    "w:rPr",
    "w:t",
    "w:ruby",
    "w:instrText",
    "w:fldChar",
    "w:drawing",
    "w:pict",
    "w:object",
    "wps:wsp",
];

impl Walker<'_, '_> {
    pub fn run(&mut self, body: &str) {
        let before_ruby = crate::xml_tag_scan::direct_xml_children(body)
            .into_iter()
            .find(|(_, local, _)| *local == "ruby")
            .map_or(body, |(_, _, ruby)| {
                let off = ruby.as_ptr() as usize - body.as_ptr() as usize;
                &body[..off]
            });
        let rpr = child_body(before_ruby, "rPr");
        let def = self.merged(rpr);
        if def.vanish == Some(true) {
            return;
        }
        let run = self.style_of(&def, rpr);
        let mut at = 0;
        while let Some((rel, tag)) = tags(&body[at..]).next() {
            let start = at + rel;
            at += tag.end;
            if tag.closing {
                continue;
            }
            let mut inner = "";
            if !tag.self_closing && RUN_ELEMENTS.contains(&tag.name) {
                at = element_end(body, start, tag.name);
                inner = split_block(&body[start..at]).1;
            }
            match tag.name {
                "w:drawing" | "w:pict" | "w:object" | "wps:wsp" => {
                    self.flush(&run);
                    self.drawing(&body[start..at], &run);
                }
                "w:ruby" => {
                    self.flush(&run);
                    let (text, style) = parse_ruby(inner, &def, &run.style);
                    self.push_text(&text, &run, &style);
                }
                name => self.piece(name, tag.attrs, inner, &run),
            }
        }
        self.flush(&run);
    }

    /// One element of a run that holds or stands for text.
    fn piece(&mut self, name: &str, attrs: &str, body: &str, run: &RunStyle) {
        match name {
            "w:t" => self.add_text(&decode_xml_entities(body, InvalidXmlCharPolicy::Strip)),
            "w:tab" => self.add_text("\t"),
            "w:ptab" => self.position_tab(attrs, run),
            "w:cr" => self.add_text("\n"),
            "w:noBreakHyphen" => self.add_text("-"),
            "w:sym" => {
                let font = attr_value(attrs, "w:font").unwrap_or_default();
                let code = w_attr(attrs, "char").unwrap_or("");
                self.add_text(&token("s", &format!("{code}|{font}")));
            }
            "w:dayShort" | "w:dayLong" | "w:monthShort" | "w:yearShort" | "w:yearLong" => {
                self.add_text(&token("d", &name[2..]));
            }
            // The month is named at layout time, in the language of the text around it (#3419).
            "w:monthLong" => self.add_text(&token("m", &run.lang)),
            "w:br" if w_attr(attrs, "type") == Some("page") => {
                self.flush(run);
                self.segments.push(Segment::PageBreak);
            }
            "w:br" => self.text.push('\n'),
            "w:pgNum" => {
                self.flush(run);
                self.page_number(&Field::page(), run);
            }
            "w:instrText" => {
                if let Some(field) = self.fields.last_mut() {
                    field.add_instruction(body);
                }
            }
            "w:fldChar" => self.field_char(attrs, body, run),
            "w:footnoteReference" | "w:endnoteReference" => {
                let id = w_attr(attrs, "id").filter(|id| !matches!(*id, "" | "-1" | "0"));
                let Some(id) = id else { return };
                self.flush(run);
                if self.may_add() {
                    let is_end = name == "w:endnoteReference";
                    let custom = has_custom_mark(attrs);
                    self.push(make_note_ref_run(
                        id.to_string(),
                        custom,
                        is_end,
                        &run.style,
                    ));
                }
            }
            _ => {}
        }
    }

    fn position_tab(&mut self, attrs: &str, run: &RunStyle) {
        let Some(align) = w_attr(attrs, "alignment").filter(|v| !v.is_empty()) else {
            self.add_text("\t");
            return;
        };
        self.flush(run);
        if self.may_add() {
            let indent = w_attr(attrs, "relativeTo") == Some("indent");
            let leader = w_attr(attrs, "leader").unwrap_or("none");
            self.push(DocxRun {
                text: token("t", &format!("{align}|{indent}|{leader}")),
                style: run.style.clone(),
                ..DocxRun::default()
            });
        }
    }

    fn field_char(&mut self, attrs: &str, body: &str, run: &RunStyle) {
        match w_attr(attrs, "fldCharType") {
            Some("begin") => self.fields.push(Field::begin(body)),
            Some("separate") => {
                if let Some(mut field) = self.fields.pop() {
                    field.separate();
                    field.href = self.checked_link(field.href.take());
                    self.fields.push(field);
                }
            }
            Some("end") => {
                self.flush(run);
                let Some(field) = self.fields.last_mut().map(std::mem::take) else {
                    return;
                };
                let depth = self.fields.len() - 1;
                // Inside another field's instruction the number is not shown (#2629).
                let shown = !self.fields[..depth].iter().any(|outer| !outer.in_result);
                // The link of the field still covers what the field itself writes.
                self.fields[depth].in_result = field.in_result;
                self.fields[depth].href.clone_from(&field.href);
                if shown {
                    self.page_number(&field, run);
                }
                if let Some(text) = &field.fallback {
                    let mut style = run.style.clone();
                    style.font_size = field.fallback_size.unwrap_or(style.font_size);
                    self.push_text(text, run, &style);
                }
                self.fields.pop();
            }
            _ => {}
        }
    }

    /// Writes what a field shows that saved no result, and page numbers.
    pub fn page_number(&mut self, field: &Field, run: &RunStyle) {
        if !field.in_result && shows_instruction(&field.instr) {
            self.push_text(&token("=", &field.instr), run, &run.style);
        }
        // A field without a saved result has no `separate` to classify it.
        let page_field = if field.in_result {
            field.page_token.clone()
        } else {
            page_field_token(&field.instr)
        };
        if page_field.is_some() {
            let saved = if field.saved.is_empty() {
                "1"
            } else {
                &field.saved
            };
            let style = DocxRunStyle {
                page_field,
                ..run.style.clone()
            };
            self.push_text(saved, run, &style);
        }
    }
}
