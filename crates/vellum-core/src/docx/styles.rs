//! DOCX `word/styles.xml` parser with `docDefaults`, `basedOn`, tabs, and relative units (#3890).

pub(crate) mod box_props;
pub(crate) mod measure;
pub(crate) mod run_props;
mod tabs;
pub(crate) mod text_paint;

use std::collections::HashMap;

use crate::docx::run_effects::parse_shading_fill_and_pattern;
pub use crate::docx::style_props::{
    DocxStyleDef, DocxStyleTab, resolve_style, resolve_style_with_table, resolve_table_style,
};
pub(crate) use crate::docx::style_props::{
    compute_line_height_for_font, relative_pts, strip_prop_changes, strip_tag_block,
};
use crate::docx::table_borders::{RawTableBorders, parse_raw_borders};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::find_attr;

pub(crate) fn w_attr<'a>(attrs: &'a str, key: &str) -> Option<&'a str> {
    find_attr(attrs, &format!("w:{key}")).or_else(|| find_attr(attrs, key))
}

pub(crate) fn parse_toggle(body: &str, tag: &str) -> Option<bool> {
    let blk = find_tag_blocks(body, tag).into_iter().next()?;
    let val = w_attr(split_block(blk).0, "val");
    Some(val.is_none_or(is_on_value))
}

/// Every other value of a toggle, also none at all, switches it on.
pub(crate) fn is_on_value(val: &str) -> bool {
    !["0", "false", "off", "none"]
        .iter()
        .any(|off| val.eq_ignore_ascii_case(off))
}

fn parse_toggle_attr(attrs: &str, key: &str) -> Option<bool> {
    w_attr(attrs, key).map(is_on_value)
}

pub(crate) fn normalize_hex(raw: &str) -> Option<String> {
    let s = raw.trim().trim_start_matches('#');
    if s.eq_ignore_ascii_case("auto") || s.len() != 6 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(format!("#{}", s.to_ascii_lowercase()))
}

pub(crate) use box_props::{BorderPatch, parse_border_edge, parse_ppr_style};
pub(crate) use measure::{parse_measure, twips_pt};
pub(crate) use run_props::{fit_width, merge_char_style, parse_rpr_style, run_style};
pub(crate) use tabs::{finalize_tabs, merge_style_tabs};

#[derive(Debug, Clone, Default)]
pub struct TableStyleExtra {
    pub(crate) tbl_borders: Option<RawTableBorders>,
    pub first_row_rpr: Option<DocxStyleDef>,
    pub first_row_shading: Option<String>,
}

#[derive(Debug, Default)]
pub struct ParsedStyles {
    pub defaults: DocxStyleDef,
    pub styles: HashMap<String, DocxStyleDef>,
    pub table_styles: HashMap<String, DocxStyleDef>,
    pub table_style_regions: HashMap<String, TableStyleExtra>,
    /// Each table style's own XML, for the conditional parts `tables/style.rs` reads.
    pub table_style_xml: HashMap<String, String>,
    pub default_para_style: Option<String>,
    /// `w:defaultTabStop` of the settings part, in points.
    pub default_tab_stop_pt: Option<f64>,
    /// The theme of the document, for shapes that name its colours.
    pub shape_theme: Option<crate::pptx::theme::PptxThemeColors>,
}

/// `Title` counts as a first heading and `Subtitle` as a second one, by id or name.
fn heading_from_style(id: &str, body: &str) -> Option<usize> {
    let name = find_tag_blocks(body, "name").into_iter().next();
    let name = name.and_then(|b| w_attr(split_block(b).0, "val"));
    let text = format!("{id} {}", name.unwrap_or("")).to_ascii_lowercase();
    let mut words = text.split(|c: char| !c.is_ascii_alphanumeric() && c != '_');
    let has = |word: &str| words.clone().any(|w| w == word);
    if has("subtitle") {
        return Some(2);
    }
    if has("title") {
        return Some(1);
    }
    let _ = words.next();
    let rest = text.split_once("heading")?.1.trim_start();
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    let level: usize = rest[..digits].parse().ok()?;
    Some(level.clamp(1, 6))
}

#[must_use]
pub fn parse_styles_xml(xml: &str) -> ParsedStyles {
    let mut out = ParsedStyles::default();
    if let Some(dd) = find_tag_blocks(xml, "docDefaults").into_iter().next() {
        let body = split_block(dd).1;
        if let Some(rpr) = find_tag_blocks(body, "rPr").into_iter().next() {
            out.defaults
                .apply_over(&parse_rpr_style(split_block(rpr).1));
        }
        if let Some(ppr) = find_tag_blocks(body, "pPr").into_iter().next() {
            out.defaults
                .apply_over(&parse_ppr_style(split_block(ppr).1));
        }
    }
    for st in find_tag_blocks(xml, "style") {
        let (attrs, body) = split_block(st);
        let Some(id) = w_attr(attrs, "styleId") else {
            continue;
        };
        if w_attr(attrs, "type") == Some("paragraph")
            && matches!(w_attr(attrs, "default"), Some("1" | "true"))
        {
            out.default_para_style = Some(id.to_string());
        }
        let mut def = DocxStyleDef {
            based_on: find_tag_blocks(body, "basedOn")
                .into_iter()
                .next()
                .and_then(|b| w_attr(split_block(b).0, "val").map(str::to_string)),
            heading_level: heading_from_style(id, body),
            ..Default::default()
        };
        let base_body = if w_attr(attrs, "type") == Some("table") {
            strip_tag_block(body, "tblStylePr")
        } else {
            std::borrow::Cow::Borrowed(body)
        };
        if let Some(ppr) = find_tag_blocks(&base_body, "pPr").into_iter().next() {
            def.apply_over(&parse_ppr_style(split_block(ppr).1));
        }
        if let Some(rpr) = find_tag_blocks(&base_body, "rPr").into_iter().next() {
            def.apply_over(&parse_rpr_style(split_block(rpr).1));
        }
        if w_attr(attrs, "type") == Some("table") {
            let mut extra = TableStyleExtra::default();
            if let Some(tp) = find_tag_blocks(body, "tblPr").into_iter().next() {
                extra.tbl_borders = parse_raw_borders(split_block(tp).1, "tblBorders");
            }
            for reg in find_tag_blocks(body, "tblStylePr") {
                let (ra, rb) = split_block(reg);
                if w_attr(ra, "type") == Some("firstRow") {
                    if let Some(rp) = find_tag_blocks(rb, "rPr").into_iter().next() {
                        extra.first_row_rpr = Some(parse_rpr_style(split_block(rp).1));
                    }
                    if let Some(tc) = find_tag_blocks(rb, "tcPr").into_iter().next() {
                        extra.first_row_shading =
                            parse_shading_fill_and_pattern(split_block(tc).1).0;
                    }
                }
            }
            out.table_style_xml.insert(id.to_string(), st.to_string());
            out.table_style_regions.insert(id.to_string(), extra);
            out.table_styles.insert(id.to_string(), def);
        } else {
            out.styles.insert(id.to_string(), def);
        }
    }
    out
}
