//! DOCX `word/styles.xml` parser with `docDefaults`, `basedOn`, tabs, and relative units (#3890).

use std::collections::HashMap;

use crate::docx::run_effects::{
    DocxDropCap, DocxLineSpacing, DocxParagraphFrame, parse_east_asian_layout, parse_emphasis_mark,
    parse_highlight, parse_num_attr_scaled, parse_shading_fill_and_pattern, parse_text_border,
    parse_underline_extra,
};
pub use crate::docx::style_props::{
    DocxStyleDef, DocxStyleTab, resolve_style, resolve_style_with_table, resolve_table_style,
};
pub(crate) use crate::docx::style_props::{
    compute_line_height, finalize_tabs, relative_pts, strip_prop_changes, strip_tag_block,
};
use crate::docx::style_props::{parse_int_attr, parse_tabs};
use crate::docx::table_borders::{RawTableBorders, parse_raw_borders};
use crate::docx::types::{DocxBorderEdge, DocxParagraphBorders};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::find_attr;

pub(crate) fn twips_pt(attrs: &str, key: &str) -> Option<f64> {
    let v = find_attr(attrs, key)
        .or_else(|| find_attr(attrs, &format!("w:{key}")))?
        .parse::<f64>()
        .ok()?;
    v.is_finite().then_some(v / 20.0)
}

pub(crate) fn w_attr<'a>(attrs: &'a str, key: &str) -> Option<&'a str> {
    find_attr(attrs, &format!("w:{key}")).or_else(|| find_attr(attrs, key))
}

pub(crate) fn parse_toggle(body: &str, tag: &str) -> Option<bool> {
    let blk = find_tag_blocks(body, tag).into_iter().next()?;
    let val = w_attr(split_block(blk).0, "val");
    Some(!matches!(val, Some("0" | "false" | "off" | "none")))
}

fn parse_toggle_attr(attrs: &str, key: &str) -> Option<bool> {
    let val = w_attr(attrs, key)?;
    Some(!matches!(val, "0" | "false" | "off" | "none"))
}

pub(crate) fn normalize_hex(raw: &str) -> Option<String> {
    let s = raw.trim().trim_start_matches('#');
    if s.eq_ignore_ascii_case("auto") || s.len() != 6 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(format!("#{}", s.to_ascii_lowercase()))
}

pub(crate) fn parse_border_edge(blk: &str) -> Option<DocxBorderEdge> {
    let attrs = split_block(blk).0;
    let val = w_attr(attrs, "val")?;
    if val == "none" || val == "nil" {
        return None;
    }
    let sz = w_attr(attrs, "sz")
        .and_then(|s| s.parse::<f64>().ok())
        .map_or(0.5, |v| (v / 8.0).max(0.25));
    let color = w_attr(attrs, "color")
        .and_then(normalize_hex)
        .unwrap_or_else(|| "#111827".to_string());
    let space_pt = w_attr(attrs, "space")
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v > 0.0);
    Some(DocxBorderEdge {
        style: None,
        color,
        size_pt: sz,
        space_pt,
    })
}

pub(crate) fn parse_p_borders(ppr_body: &str) -> Option<DocxParagraphBorders> {
    let bdr = find_tag_blocks(ppr_body, "pBdr").into_iter().next()?;
    let body = split_block(bdr).1;
    let edge = |t: &str| {
        find_tag_blocks(body, t)
            .into_iter()
            .next()
            .and_then(parse_border_edge)
    };
    let pb = DocxParagraphBorders {
        top: edge("top"),
        bottom: edge("bottom"),
        left: edge("left").or_else(|| edge("start")),
        right: edge("right").or_else(|| edge("end")),
    };
    (pb.top.is_some() || pb.bottom.is_some() || pb.left.is_some() || pb.right.is_some())
        .then_some(pb)
}

pub(crate) fn parse_rpr_style(rpr_body_raw: &str) -> DocxStyleDef {
    let rpr_cow = strip_prop_changes(rpr_body_raw);
    let rpr_body = rpr_cow.as_ref();
    let (underline, underline_style, underline_color) = parse_underline_extra(rpr_body);
    let mut s = DocxStyleDef {
        bold: parse_toggle(rpr_body, "b"),
        italic: parse_toggle(rpr_body, "i"),
        underline,
        underline_style,
        underline_color,
        strike: parse_toggle(rpr_body, "strike"),
        double_strike: parse_toggle(rpr_body, "dstrike"),
        emphasis_mark: parse_emphasis_mark(rpr_body),
        outline: parse_toggle(rpr_body, "outline"),
        vanish: parse_toggle(rpr_body, "vanish"),
        vert_align: find_tag_blocks(rpr_body, "vertAlign")
            .into_iter()
            .next()
            .and_then(|b| match w_attr(split_block(b).0, "val") {
                Some("superscript") => Some("superscript".to_string()),
                Some("subscript") => Some("subscript".to_string()),
                _ => None,
            }),
        caps: parse_toggle(rpr_body, "caps"),
        small_caps: parse_toggle(rpr_body, "smallCaps"),
        char_spacing_pt: parse_num_attr_scaled(rpr_body, "spacing", 20.0),
        char_scale_pct: parse_num_attr_scaled(rpr_body, "w", 1.0),
        position_pt: parse_num_attr_scaled(rpr_body, "position", 2.0),
        ..Default::default()
    };
    if let Some(sz) = find_tag_blocks(rpr_body, "sz").into_iter().next()
        && let Some(v) = w_attr(split_block(sz).0, "val").and_then(|x| x.parse::<f64>().ok())
        && v > 0.0
    {
        s.font_size = Some(v / 2.0);
    }
    if let Some(c) = find_tag_blocks(rpr_body, "color").into_iter().next()
        && let Some(hex) = w_attr(split_block(c).0, "val").and_then(normalize_hex)
    {
        s.color = Some(hex);
    }
    if let Some(rf) = find_tag_blocks(rpr_body, "rFonts").into_iter().next() {
        let a = split_block(rf).0;
        s.font_family = w_attr(a, "ascii").map(str::to_string);
        s.h_ansi_font = w_attr(a, "hAnsi").map(str::to_string);
        s.east_asia_font = w_attr(a, "eastAsia").map(str::to_string);
    }
    s.highlight = parse_highlight(rpr_body);
    let (shd, pat) = parse_shading_fill_and_pattern(rpr_body);
    s.shading = shd;
    s.shading_pattern = pat;
    s.text_border = parse_text_border(rpr_body);
    s.east_asian_layout = parse_east_asian_layout(rpr_body);
    s
}

#[allow(clippy::too_many_lines)]
pub(crate) fn parse_ppr_style(ppr_body_raw: &str) -> DocxStyleDef {
    let no_chg = strip_prop_changes(ppr_body_raw);
    let clean_cow = strip_tag_block(&no_chg, "rPr");
    let ppr_body = clean_cow.as_ref();
    let mut s = DocxStyleDef::default();
    if let Some(jc) = find_tag_blocks(ppr_body, "jc").into_iter().next() {
        s.align = Some(
            match w_attr(split_block(jc).0, "val") {
                Some("center") => "center",
                Some("right" | "end") => "right",
                Some("both") => "justify",
                Some("distribute") => "distribute",
                _ => "left",
            }
            .to_string(),
        );
    }
    if let Some(sp) = find_tag_blocks(ppr_body, "spacing").into_iter().next() {
        let a = split_block(sp).0;
        s.space_before = twips_pt(a, "before");
        s.space_after = twips_pt(a, "after");
        s.before_lines = parse_int_attr(a, "beforeLines");
        s.after_lines = parse_int_attr(a, "afterLines");
        s.before_autospacing = parse_toggle_attr(a, "beforeAutospacing");
        s.after_autospacing = parse_toggle_attr(a, "afterAutospacing");
        if let Some(line_raw) = w_attr(a, "line").and_then(|v| v.parse::<f64>().ok())
            && line_raw > 0.0
        {
            let rule = match w_attr(a, "lineRule") {
                Some("exact") => "exact",
                Some("atLeast") => "atLeast",
                _ => "auto",
            };
            s.line_spacing = Some(DocxLineSpacing {
                line: line_raw,
                rule,
            });
        }
    }
    if let Some(ind) = find_tag_blocks(ppr_body, "ind").into_iter().next() {
        let a = split_block(ind).0;
        s.indent_left = twips_pt(a, "left").or_else(|| twips_pt(a, "start"));
        s.indent_right = twips_pt(a, "right").or_else(|| twips_pt(a, "end"));
        s.first_line_indent =
            twips_pt(a, "firstLine").or_else(|| twips_pt(a, "hanging").map(|h| -h));
        s.indent_left_chars =
            parse_int_attr(a, "leftChars").or_else(|| parse_int_attr(a, "startChars"));
        s.indent_right_chars =
            parse_int_attr(a, "rightChars").or_else(|| parse_int_attr(a, "endChars"));
        s.first_line_chars = parse_int_attr(a, "firstLineChars");
        s.hanging_chars = parse_int_attr(a, "hangingChars");
    }
    if let Some(ol) = find_tag_blocks(ppr_body, "outlineLvl").into_iter().next()
        && let Some(v) = w_attr(split_block(ol).0, "val").and_then(|x| x.parse::<usize>().ok())
        && v < 9
    {
        s.outline_lvl = Some(v);
    }
    s.keep_next = parse_toggle(ppr_body, "keepNext");
    s.keep_lines = parse_toggle(ppr_body, "keepLines");
    s.contextual_spacing = parse_toggle(ppr_body, "contextualSpacing");
    s.page_break_before = parse_toggle(ppr_body, "pageBreakBefore");
    if let Some(fp) = find_tag_blocks(ppr_body, "framePr").into_iter().next() {
        let a = split_block(fp).0;
        if matches!(w_attr(a, "dropCap"), Some("drop" | "margin")) {
            let lines = w_attr(a, "lines")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(3)
                .max(1);
            s.drop_cap = Some(DocxDropCap { lines });
        } else if twips_pt(a, "w").is_some() || twips_pt(a, "h").is_some() {
            let anchor = |k: &str| match w_attr(a, k) {
                Some("page") => "page",
                Some("margin") => "margin",
                _ => "text",
            };
            s.frame = Some(DocxParagraphFrame {
                width: twips_pt(a, "w").unwrap_or(0.0),
                height: twips_pt(a, "h").unwrap_or(0.0),
                x: twips_pt(a, "x").unwrap_or(0.0),
                y: twips_pt(a, "y").unwrap_or(0.0),
                horizontal: anchor("hAnchor").to_string(),
                vertical: anchor("vAnchor").to_string(),
                horizontal_space: twips_pt(a, "hSpace").unwrap_or(0.0),
                vertical_space: twips_pt(a, "vSpace").unwrap_or(0.0),
                wrap: w_attr(a, "wrap") != Some("none"),
                x_align: w_attr(a, "xAlign").map(str::to_string),
                y_align: w_attr(a, "yAlign").map(str::to_string),
            });
        }
    }
    if !find_tag_blocks(ppr_body, "shd").is_empty() {
        let (shd, pat) = parse_shading_fill_and_pattern(ppr_body);
        s.has_p_shading = true;
        s.p_shading = shd;
        s.p_shading_pattern = pat;
    }
    if let Some(np) = find_tag_blocks(ppr_body, "numPr").into_iter().next() {
        let nb = split_block(np).1;
        s.num_id = find_tag_blocks(nb, "numId")
            .into_iter()
            .next()
            .and_then(|b| w_attr(split_block(b).0, "val").map(str::to_string));
        s.ilvl = find_tag_blocks(nb, "ilvl")
            .into_iter()
            .next()
            .and_then(|b| w_attr(split_block(b).0, "val")?.parse::<usize>().ok());
    }
    s.borders = parse_p_borders(ppr_body);
    s.tabs = parse_tabs(ppr_body);
    s.word_wrap = parse_toggle(ppr_body, "wordWrap");
    s.widow_control = parse_toggle(ppr_body, "widowControl");
    s
}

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
    pub default_para_style: Option<String>,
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
            out.table_style_regions.insert(id.to_string(), extra);
            out.table_styles.insert(id.to_string(), def);
        } else {
            out.styles.insert(id.to_string(), def);
        }
    }
    out
}
