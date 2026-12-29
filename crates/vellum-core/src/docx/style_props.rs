//! DOCX style property definitions, revision stripping, tabs, and relative units (#2545, #2761, #3365).

use std::collections::{BTreeMap, HashMap};

use crate::docx::run_effects::{
    DocxDropCap, DocxEastAsianLayout, DocxLineSpacing, DocxParagraphFrame, DocxShadingPattern,
};
use crate::docx::styles::text_paint::{DocxGlow, DocxTextGradient};
use crate::docx::styles::{BorderPatch, ParsedStyles, parse_measure, w_attr};
use crate::docx::types::{DocxBorderEdge, DocxTabStop};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;

#[derive(Debug, Clone)]
pub struct DocxStyleTab {
    pub clear: bool,
    pub stop: DocxTabStop,
}

#[derive(Debug, Clone, Default)]
pub struct DocxStyleDef {
    pub based_on: Option<String>,
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub underline: Option<bool>,
    pub underline_style: Option<String>,
    pub underline_color: Option<String>,
    pub strike: Option<bool>,
    pub double_strike: Option<bool>,
    pub emphasis_mark: Option<String>,
    pub outline: Option<bool>,
    pub emboss: Option<bool>,
    pub imprint: Option<bool>,
    pub shadow: Option<bool>,
    pub kern_from_pt: Option<f64>,
    pub text_fill_color: Option<String>,
    pub text_gradient: Option<DocxTextGradient>,
    pub glow: Option<DocxGlow>,
    /// Complex-script values, used instead of the Latin ones by right-to-left runs (#2600).
    pub complex_script: Option<bool>,
    pub font_size_cs: Option<f64>,
    pub font_family_cs: Option<String>,
    pub bold_cs: Option<bool>,
    pub italic_cs: Option<bool>,
    pub vanish: Option<bool>,
    pub vert_align: Option<String>,
    pub caps: Option<bool>,
    pub small_caps: Option<bool>,
    pub font_size: Option<f64>,
    pub color: Option<String>,
    pub font_family: Option<String>,
    pub h_ansi_font: Option<String>,
    pub east_asia_font: Option<String>,
    pub char_spacing_pt: Option<f64>,
    pub char_scale_pct: Option<f64>,
    pub position_pt: Option<f64>,
    pub highlight: Option<String>,
    pub shading: Option<String>,
    pub shading_pattern: Option<DocxShadingPattern>,
    pub has_p_shading: bool,
    pub p_shading: Option<String>,
    pub p_shading_pattern: Option<DocxShadingPattern>,
    /// The inner `None` removes an inherited border.
    #[allow(clippy::option_option)]
    pub text_border: Option<Option<DocxBorderEdge>>,
    pub east_asian_layout: Option<DocxEastAsianLayout>,
    pub align: Option<String>,
    pub space_before: Option<f64>,
    pub space_after: Option<f64>,
    pub before_lines: Option<i64>,
    pub after_lines: Option<i64>,
    pub before_autospacing: Option<bool>,
    pub after_autospacing: Option<bool>,
    pub line_spacing: Option<DocxLineSpacing>,
    pub indent_left: Option<f64>,
    pub indent_right: Option<f64>,
    pub first_line_indent: Option<f64>,
    pub indent_left_chars: Option<i64>,
    pub indent_right_chars: Option<i64>,
    pub first_line_chars: Option<i64>,
    pub hanging_chars: Option<i64>,
    pub keep_next: Option<bool>,
    pub keep_lines: Option<bool>,
    pub contextual_spacing: Option<bool>,
    pub word_wrap: Option<bool>,
    pub widow_control: Option<bool>,
    pub page_break_before: Option<bool>,
    pub drop_cap: Option<DocxDropCap>,
    pub frame: Option<DocxParagraphFrame>,
    pub heading_level: Option<usize>,
    pub bidi: Option<bool>,
    pub auto_space_de: Option<bool>,
    pub auto_space_dn: Option<bool>,
    pub text_alignment: Option<&'static str>,
    pub suppress_line_numbers: Option<bool>,
    pub borders: BorderPatch,
    pub tabs: Vec<DocxStyleTab>,
    pub num_id: Option<String>,
    pub ilvl: Option<usize>,
}

impl DocxStyleDef {
    pub fn apply_rpr_over(&mut self, other: &Self) {
        macro_rules! ov {
            ($f:ident) => {
                if other.$f.is_some() {
                    self.$f.clone_from(&other.$f);
                }
            };
        }
        ov!(bold);
        ov!(italic);
        ov!(underline);
        ov!(underline_style);
        ov!(underline_color);
        ov!(strike);
        ov!(double_strike);
        ov!(emphasis_mark);
        ov!(outline);
        ov!(emboss);
        ov!(imprint);
        ov!(shadow);
        ov!(kern_from_pt);
        ov!(text_fill_color);
        ov!(text_gradient);
        ov!(glow);
        ov!(complex_script);
        ov!(font_size_cs);
        ov!(font_family_cs);
        ov!(bold_cs);
        ov!(italic_cs);
        ov!(vanish);
        ov!(vert_align);
        ov!(caps);
        ov!(small_caps);
        ov!(font_size);
        ov!(color);
        ov!(font_family);
        ov!(h_ansi_font);
        ov!(east_asia_font);
        ov!(char_spacing_pt);
        ov!(char_scale_pct);
        ov!(position_pt);
        ov!(highlight);
        ov!(shading);
        ov!(shading_pattern);
        ov!(text_border);
        ov!(east_asian_layout);
    }

    pub fn apply_over(&mut self, other: &Self) {
        self.apply_rpr_over(other);
        macro_rules! ov {
            ($f:ident) => {
                if other.$f.is_some() {
                    self.$f.clone_from(&other.$f);
                }
            };
        }
        if other.has_p_shading {
            self.has_p_shading = true;
            if other.p_shading.is_some() {
                self.p_shading.clone_from(&other.p_shading);
            }
            self.p_shading_pattern.clone_from(&other.p_shading_pattern);
        }
        ov!(align);
        ov!(space_before);
        ov!(space_after);
        ov!(before_lines);
        ov!(after_lines);
        ov!(before_autospacing);
        ov!(after_autospacing);
        ov!(line_spacing);
        ov!(indent_left);
        ov!(indent_right);
        ov!(first_line_indent);
        ov!(indent_left_chars);
        ov!(indent_right_chars);
        ov!(first_line_chars);
        ov!(hanging_chars);
        ov!(keep_next);
        ov!(keep_lines);
        ov!(contextual_spacing);
        ov!(word_wrap);
        ov!(widow_control);
        ov!(page_break_before);
        ov!(drop_cap);
        ov!(frame);
        ov!(heading_level);
        ov!(bidi);
        ov!(auto_space_de);
        ov!(auto_space_dn);
        ov!(text_alignment);
        ov!(suppress_line_numbers);
        self.borders.apply_over(&other.borders);
        ov!(num_id);
        ov!(ilvl);
        if !other.tabs.is_empty() {
            self.tabs = merge_style_tabs(&self.tabs, &other.tabs);
        }
    }
}

pub(crate) fn strip_tag_block<'a>(xml: &'a str, tag_name: &str) -> std::borrow::Cow<'a, str> {
    let open = format!("<w:{tag_name}");
    let close = format!("</w:{tag_name}>");
    if !xml.contains(&open) {
        return std::borrow::Cow::Borrowed(xml);
    }
    let mut out = String::with_capacity(xml.len());
    let mut rest = xml;
    while let Some(pos) = rest.find(&open) {
        let after_ch = rest.as_bytes().get(pos + open.len()).copied();
        if !matches!(after_ch, Some(b' ' | b'\t' | b'\r' | b'\n' | b'>' | b'/')) {
            out.push_str(&rest[..pos + open.len()]);
            rest = &rest[pos + open.len()..];
            continue;
        }
        out.push_str(&rest[..pos]);
        let after = &rest[pos..];
        let Some(gt) = after.find('>') else {
            return std::borrow::Cow::Owned(out);
        };
        if after[..gt].ends_with('/') {
            rest = &after[gt + 1..];
            continue;
        }
        let Some(end_rel) = after.find(&close) else {
            return std::borrow::Cow::Owned(out);
        };
        rest = &after[end_rel + close.len()..];
    }
    out.push_str(rest);
    std::borrow::Cow::Owned(out)
}

pub(crate) fn strip_prop_changes(xml: &str) -> std::borrow::Cow<'_, str> {
    let a = strip_tag_block(xml, "pPrChange");
    let b = strip_tag_block(&a, "rPrChange");
    match b {
        std::borrow::Cow::Borrowed(_) => a,
        std::borrow::Cow::Owned(s) => std::borrow::Cow::Owned(s),
    }
}

pub(crate) fn parse_int_attr(attrs: &str, key: &str) -> Option<i64> {
    w_attr(attrs, key)?.trim().parse::<i64>().ok()
}

#[allow(clippy::cast_precision_loss)]
pub(crate) fn relative_pts(units: Option<i64>, basis: f64) -> Option<f64> {
    match units {
        Some(u) if u != 0 => Some((u as f64) * basis / 100.0),
        _ => None,
    }
}

/// Height of a line of a font no document names, which spacing in lines counts by (#3722).
const LINE_RATIO: f64 = 1.15;

pub(crate) fn compute_line_height(font_size: f64, spacing: Option<&DocxLineSpacing>) -> f64 {
    let natural = font_size * LINE_RATIO;
    match spacing {
        Some(l) if l.rule == "exact" => (l.line / 20.0).max(6.0),
        Some(l) if l.rule == "atLeast" => natural.max(l.line / 20.0),
        Some(l) => natural * (l.line / 240.0),
        None => natural,
    }
}

pub(crate) fn parse_tabs(ppr_body: &str) -> Vec<DocxStyleTab> {
    let Some(tabs_blk) = find_tag_blocks(ppr_body, "tabs").into_iter().next() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for tb in find_tag_blocks(split_block(tabs_blk).1, "tab") {
        let a = split_block(tb).0;
        let val = w_attr(a, "val").map_or_else(|| "left".to_string(), str::to_ascii_lowercase);
        let Some(pos_pt) = w_attr(a, "pos")
            .and_then(|raw| parse_measure(raw, 20.0))
            .map(|v| v / 20.0)
            .filter(|v| *v > 0.0 && val != "num")
        else {
            continue;
        };
        let clear = val == "clear";
        let bar = (val == "bar").then_some(true);
        let align = match val.as_str() {
            "center" | "right" | "decimal" => val,
            _ => "left".to_string(),
        };
        let leader = w_attr(a, "leader").and_then(|raw| {
            let name = match raw.to_ascii_lowercase().as_str() {
                "middledot" => "middleDot",
                "dot" => "dot",
                "hyphen" => "hyphen",
                "underscore" => "underscore",
                "heavy" => "heavy",
                _ => return None,
            };
            Some(name.to_string())
        });
        out.push(DocxStyleTab {
            clear,
            stop: DocxTabStop {
                bar,
                pos_pt,
                align,
                leader,
            },
        });
    }
    out
}

pub(crate) fn merge_style_tabs(base: &[DocxStyleTab], over: &[DocxStyleTab]) -> Vec<DocxStyleTab> {
    #[allow(clippy::cast_possible_truncation)]
    let key = |p: f64| (p * 100.0).round() as i64;
    let mut map: BTreeMap<i64, DocxStyleTab> = BTreeMap::new();
    for t in base {
        map.insert(key(t.stop.pos_pt), t.clone());
    }
    for t in over {
        let k = key(t.stop.pos_pt);
        if t.clear {
            map.remove(&k);
        } else {
            map.insert(k, t.clone());
        }
    }
    map.into_values().collect()
}

pub(crate) fn finalize_tabs(tabs: &[DocxStyleTab]) -> Option<Vec<DocxTabStop>> {
    let mut out: Vec<DocxTabStop> = tabs
        .iter()
        .filter(|t| !t.clear)
        .map(|t| t.stop.clone())
        .collect();
    if out.is_empty() {
        return None;
    }
    out.sort_by(|a, b| {
        a.pos_pt
            .partial_cmp(&b.pos_pt)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    Some(out)
}

fn resolve_chain(map: &HashMap<String, DocxStyleDef>, start: Option<&str>) -> DocxStyleDef {
    let mut chain = Vec::new();
    let mut cur = start;
    let mut depth = 0usize;
    while let Some(id) = cur {
        if depth > 32 {
            break;
        }
        let Some(def) = map.get(id) else {
            break;
        };
        chain.push(def);
        cur = def.based_on.as_deref();
        depth += 1;
    }
    let mut out = DocxStyleDef::default();
    for def in chain.into_iter().rev() {
        out.apply_over(def);
    }
    out
}

#[must_use]
pub fn resolve_style_with_table(
    parsed: &ParsedStyles,
    style_id: Option<&str>,
    table_style: Option<&DocxStyleDef>,
) -> DocxStyleDef {
    let mut out = parsed.defaults.clone();
    if let Some(ts) = table_style {
        out.apply_over(ts);
    }
    let para_chain = resolve_chain(
        &parsed.styles,
        style_id.or(parsed.default_para_style.as_deref()),
    );
    out.apply_over(&para_chain);
    out
}

#[must_use]
pub fn resolve_table_style(parsed: &ParsedStyles, style_id: Option<&str>) -> Option<DocxStyleDef> {
    let id = style_id?;
    parsed
        .table_styles
        .contains_key(id)
        .then(|| resolve_chain(&parsed.table_styles, Some(id)))
}

#[must_use]
pub fn resolve_style(parsed: &ParsedStyles, style_id: Option<&str>) -> DocxStyleDef {
    resolve_style_with_table(parsed, style_id, None)
}
