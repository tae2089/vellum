//! DOCX `word/styles.xml` parser with `docDefaults` and `basedOn` inheritance (#3890).

use std::collections::HashMap;

use crate::docx::run_effects::{
    DocxEastAsianLayout, DocxShadingPattern, parse_east_asian_layout, parse_highlight,
    parse_shading_fill_and_pattern, parse_text_border,
};
use crate::docx::types::{DocxBorderEdge, DocxParagraphBorders};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::find_attr;

#[derive(Debug, Clone, Default)]
pub struct DocxStyleDef {
    pub based_on: Option<String>,
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub underline: Option<bool>,
    pub strike: Option<bool>,
    pub vanish: Option<bool>,
    pub font_size: Option<f64>,
    pub color: Option<String>,
    pub font_family: Option<String>,
    pub east_asia_font: Option<String>,
    pub highlight: Option<String>,
    pub shading: Option<String>,
    pub shading_pattern: Option<DocxShadingPattern>,
    pub text_border: Option<DocxBorderEdge>,
    pub east_asian_layout: Option<DocxEastAsianLayout>,
    pub align: Option<String>,
    pub space_before: Option<f64>,
    pub space_after: Option<f64>,
    pub indent_left: Option<f64>,
    pub first_line_indent: Option<f64>,
    pub outline_lvl: Option<usize>,
    pub borders: Option<DocxParagraphBorders>,
}

impl DocxStyleDef {
    pub fn apply_over(&mut self, other: &Self) {
        if other.bold.is_some() {
            self.bold = other.bold;
        }
        if other.italic.is_some() {
            self.italic = other.italic;
        }
        if other.underline.is_some() {
            self.underline = other.underline;
        }
        if other.strike.is_some() {
            self.strike = other.strike;
        }
        if other.vanish.is_some() {
            self.vanish = other.vanish;
        }
        if other.font_size.is_some() {
            self.font_size = other.font_size;
        }
        if other.color.is_some() {
            self.color.clone_from(&other.color);
        }
        if other.font_family.is_some() {
            self.font_family.clone_from(&other.font_family);
        }
        if other.east_asia_font.is_some() {
            self.east_asia_font.clone_from(&other.east_asia_font);
        }
        if other.highlight.is_some() {
            self.highlight.clone_from(&other.highlight);
        }
        if other.shading.is_some() {
            self.shading.clone_from(&other.shading);
        }
        if other.shading_pattern.is_some() {
            self.shading_pattern.clone_from(&other.shading_pattern);
        }
        if other.text_border.is_some() {
            self.text_border.clone_from(&other.text_border);
        }
        if other.east_asian_layout.is_some() {
            self.east_asian_layout.clone_from(&other.east_asian_layout);
        }
        if other.align.is_some() {
            self.align.clone_from(&other.align);
        }
        if other.space_before.is_some() {
            self.space_before = other.space_before;
        }
        if other.space_after.is_some() {
            self.space_after = other.space_after;
        }
        if other.indent_left.is_some() {
            self.indent_left = other.indent_left;
        }
        if other.first_line_indent.is_some() {
            self.first_line_indent = other.first_line_indent;
        }
        if other.outline_lvl.is_some() {
            self.outline_lvl = other.outline_lvl;
        }
        if other.borders.is_some() {
            self.borders.clone_from(&other.borders);
        }
    }
}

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

fn parse_toggle(body: &str, tag: &str) -> Option<bool> {
    let blk = find_tag_blocks(body, tag).into_iter().next()?;
    let val = w_attr(split_block(blk).0, "val");
    Some(!matches!(val, Some("0" | "false" | "none")))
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
    Some(DocxBorderEdge {
        style: None,
        color,
        size_pt: sz,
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
        left: edge("left"),
        right: edge("right"),
    };
    (pb.top.is_some() || pb.bottom.is_some() || pb.left.is_some() || pb.right.is_some())
        .then_some(pb)
}

pub(crate) fn parse_rpr_style(rpr_body: &str) -> DocxStyleDef {
    let mut s = DocxStyleDef {
        bold: parse_toggle(rpr_body, "b"),
        italic: parse_toggle(rpr_body, "i"),
        strike: parse_toggle(rpr_body, "strike"),
        vanish: parse_toggle(rpr_body, "vanish"),
        ..Default::default()
    };
    if let Some(u) = find_tag_blocks(rpr_body, "u").into_iter().next() {
        s.underline = Some(w_attr(split_block(u).0, "val") != Some("none"));
    }
    if let Some(sz) = find_tag_blocks(rpr_body, "sz").into_iter().next()
        && let Some(v) = w_attr(split_block(sz).0, "val").and_then(|x| x.parse::<f64>().ok())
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
        s.font_family = w_attr(a, "ascii")
            .or_else(|| w_attr(a, "hAnsi"))
            .map(str::to_string);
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

pub(crate) fn parse_ppr_style(ppr_body: &str) -> DocxStyleDef {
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
    }
    if let Some(ind) = find_tag_blocks(ppr_body, "ind").into_iter().next() {
        let a = split_block(ind).0;
        s.indent_left = twips_pt(a, "left").or_else(|| twips_pt(a, "start"));
        s.first_line_indent =
            twips_pt(a, "firstLine").or_else(|| twips_pt(a, "hanging").map(|h| -h));
    }
    if let Some(ol) = find_tag_blocks(ppr_body, "outlineLvl").into_iter().next()
        && let Some(v) = w_attr(split_block(ol).0, "val").and_then(|x| x.parse::<usize>().ok())
        && v < 9
    {
        s.outline_lvl = Some(v);
    }
    s.borders = parse_p_borders(ppr_body);
    s
}

#[derive(Debug, Default)]
pub struct ParsedStyles {
    pub defaults: DocxStyleDef,
    pub styles: HashMap<String, DocxStyleDef>,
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
        if let Some(ppr) = find_tag_blocks(body, "pPr").into_iter().next() {
            def.apply_over(&parse_ppr_style(split_block(ppr).1));
        }
        if let Some(rpr) = find_tag_blocks(body, "rPr").into_iter().next() {
            def.apply_over(&parse_rpr_style(split_block(rpr).1));
        }
        out.styles.insert(id.to_string(), def);
    }
    out
}

#[must_use]
pub fn resolve_style(parsed: &ParsedStyles, style_id: Option<&str>) -> DocxStyleDef {
    let mut chain = Vec::new();
    let mut cur = style_id.or(parsed.default_para_style.as_deref());
    let mut depth = 0usize;
    while let Some(id) = cur {
        if depth >= 16 {
            break;
        }
        let Some(def) = parsed.styles.get(id) else {
            break;
        };
        chain.push(def);
        cur = def.based_on.as_deref();
        depth += 1;
    }
    let mut out = parsed.defaults.clone();
    for def in chain.into_iter().rev() {
        out.apply_over(def);
    }
    out
}
