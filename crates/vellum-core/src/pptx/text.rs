//! PPTX rich text, paragraph layout, bullets/autonum, body props, and hyperlinks (#3884).

use std::collections::HashMap;

use crate::pptx::shapes::MasterTxStyles;
use crate::pptx::shapes_geom::parse_emu_pt;
use crate::pptx::theme::{PptxThemeColors, resolve_drawing_color, split_block};
use crate::pptx::types::{PptxBodyText, PptxBoxInsets, PptxParagraph, PptxRun, PptxTabStop};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::{decode_entities_bounded, find_attr};

fn format_roman(mut n: usize, upper: bool) -> String {
    let pairs: &[(usize, &str)] = &[
        (1000, "m"),
        (900, "cm"),
        (500, "d"),
        (400, "cd"),
        (100, "c"),
        (90, "xc"),
        (50, "l"),
        (40, "xl"),
        (10, "x"),
        (9, "ix"),
        (5, "v"),
        (4, "iv"),
        (1, "i"),
    ];
    let mut out = String::new();
    for &(val, sym) in pairs {
        while n >= val {
            out.push_str(sym);
            n -= val;
        }
    }
    if upper { out.to_ascii_uppercase() } else { out }
}

fn format_alpha(mut n: usize, upper: bool) -> String {
    let mut chars = Vec::new();
    while n > 0 {
        n -= 1;
        let ch = char::from(b'a' + u8::try_from(n % 26).unwrap_or(0));
        chars.push(if upper { ch.to_ascii_uppercase() } else { ch });
        n /= 26;
    }
    chars.into_iter().rev().collect()
}

fn format_autonum(kind: &str, n: usize) -> String {
    match kind {
        "arabicParenR" => format!("{n})"),
        "arabicParenBoth" => format!("({n})"),
        "arabicPlain" => format!("{n}"),
        "alphaLcPeriod" => format!("{}.", format_alpha(n, false)),
        "alphaUcPeriod" => format!("{}.", format_alpha(n, true)),
        "alphaLcParenR" => format!("{})", format_alpha(n, false)),
        "alphaUcParenR" => format!("{})", format_alpha(n, true)),
        "romanLcPeriod" => format!("{}.", format_roman(n, false)),
        "romanUcPeriod" => format!("{}.", format_roman(n, true)),
        _ => format!("{n}."),
    }
}

fn parse_align(raw: Option<&str>) -> &'static str {
    match raw {
        Some("ctr") => "center",
        Some("r") => "right",
        Some("just" | "justLow") => "justify",
        Some("dist" | "thaiDist") => "distributed",
        _ => "left",
    }
}

fn parse_spacing(parent_body: &str, tag: &str) -> Option<f64> {
    let blk = find_tag_blocks(parent_body, tag).into_iter().next()?;
    let inner = split_block(blk).1;
    let pts = find_tag_blocks(inner, "spcPts").into_iter().next()?;
    find_attr(split_block(pts).0, "val")
        .and_then(|v| v.parse::<f64>().ok())
        .map(|v| v / 100.0)
}

fn parse_line_spacing(ppr_body: &str) -> (Option<f64>, Option<f64>) {
    let Some(ln_spc) = find_tag_blocks(ppr_body, "lnSpc").into_iter().next() else {
        return (None, None);
    };
    let inner = split_block(ln_spc).1;
    let pct = find_tag_blocks(inner, "spcPct")
        .into_iter()
        .next()
        .and_then(|b| find_attr(split_block(b).0, "val"))
        .and_then(|v| v.parse::<f64>().ok())
        .map(|v| v / 100_000.0);
    let pts = find_tag_blocks(inner, "spcPts")
        .into_iter()
        .next()
        .and_then(|b| find_attr(split_block(b).0, "val"))
        .and_then(|v| v.parse::<f64>().ok())
        .map(|v| v / 100.0);
    (pct, pts)
}

fn parse_tab_stops(ppr_body: &str) -> Option<Vec<PptxTabStop>> {
    let lst = find_tag_blocks(ppr_body, "tabLst").into_iter().next()?;
    let mut tabs = Vec::new();
    for tb in find_tag_blocks(split_block(lst).1, "tab") {
        let attrs = split_block(tb).0;
        let Some(pos_pt) = parse_emu_pt(attrs, "pos") else {
            continue;
        };
        let align = match find_attr(attrs, "algn") {
            Some("ctr") => "ctr",
            Some("r") => "r",
            Some("dec") => "dec",
            _ => "l",
        }
        .to_string();
        tabs.push(PptxTabStop { pos_pt, align });
    }
    (!tabs.is_empty()).then_some(tabs)
}

fn resolve_hlink(
    rpr_body: &str,
    rels: &HashMap<String, SheetRel>,
) -> (Option<String>, Option<String>) {
    let Some(hlink) = find_tag_blocks(rpr_body, "hlinkClick").into_iter().next() else {
        return (None, None);
    };
    let attrs = split_block(hlink).0;
    let action = find_attr(attrs, "action").unwrap_or("");
    let Some(rid) = find_attr(attrs, "r:id").or_else(|| find_attr(attrs, "id")) else {
        return (None, None);
    };
    let Some(rel) = rels.get(rid) else {
        return (None, None);
    };
    if action.eq_ignore_ascii_case("ppaction://hlinksldjump")
        || (!rel.is_external && rel.rel_type.ends_with("/slide"))
    {
        return (None, Some(rel.target.clone()));
    }
    if rel.is_external
        && (rel.target.starts_with("http://")
            || rel.target.starts_with("https://")
            || rel.target.starts_with("mailto:"))
    {
        return (Some(rel.target.clone()), None);
    }
    (None, None)
}

fn parse_typeface(rpr_body: &str, tag: &str) -> Option<String> {
    let blk = find_tag_blocks(rpr_body, tag).into_iter().next()?;
    let tf = find_attr(split_block(blk).0, "typeface")?.trim();
    if tf.is_empty() || tf.starts_with('+') {
        return None;
    }
    Some(tf.to_string())
}

#[derive(Default)]
pub(crate) struct ParsedBodyProps {
    pub insets: Option<PptxBoxInsets>,
    pub anchor: Option<String>,
    pub vert: Option<String>,
    pub num_col: Option<usize>,
    pub no_wrap: Option<bool>,
    pub font_scale: Option<f64>,
    pub body_text: Option<PptxBodyText>,
}

pub(crate) fn parse_body_props(sp_body: &str) -> ParsedBodyProps {
    let Some(tx_body) = find_tag_blocks(sp_body, "txBody").into_iter().next() else {
        return ParsedBodyProps::default();
    };
    let Some(body_pr) = find_tag_blocks(split_block(tx_body).1, "bodyPr")
        .into_iter()
        .next()
    else {
        return ParsedBodyProps::default();
    };
    let (attrs, inner) = split_block(body_pr);
    let l = parse_emu_pt(attrs, "lIns");
    let t = parse_emu_pt(attrs, "tIns");
    let r = parse_emu_pt(attrs, "rIns");
    let b = parse_emu_pt(attrs, "bIns");
    let insets =
        (l.is_some() || t.is_some() || r.is_some() || b.is_some()).then_some(PptxBoxInsets {
            left: l.unwrap_or(7.2),
            top: t.unwrap_or(3.6),
            right: r.unwrap_or(7.2),
            bottom: b.unwrap_or(3.6),
        });
    let anchor = find_attr(attrs, "anchor")
        .filter(|v| matches!(*v, "t" | "ctr" | "b"))
        .map(str::to_string);
    let vert = find_attr(attrs, "vert")
        .filter(|v| *v != "horz")
        .map(str::to_string);
    let num_col = find_attr(attrs, "numCol")
        .and_then(|v| v.parse::<usize>().ok())
        .filter(|n| *n > 1);
    let no_wrap = find_attr(attrs, "wrap")
        .is_some_and(|w| w == "none")
        .then_some(true);
    let font_scale = find_tag_blocks(inner, "normAutofit")
        .into_iter()
        .next()
        .and_then(|nf| find_attr(split_block(nf).0, "fontScale"))
        .and_then(|v| v.parse::<f64>().ok())
        .map(|v| v / 100_000.0)
        .filter(|v| *v > 0.0 && (*v - 1.0).abs() > 1e-4);
    let warp_preset = find_tag_blocks(inner, "prstTxWarp")
        .into_iter()
        .next()
        .and_then(|w| find_attr(split_block(w).0, "prst"))
        .filter(|p| *p != "textNoShape")
        .map(str::to_string);
    let body_text = warp_preset.map(|warp_preset| PptxBodyText {
        warp_preset: Some(warp_preset),
    });
    ParsedBodyProps {
        insets,
        anchor,
        vert,
        num_col,
        no_wrap,
        font_scale,
        body_text,
    }
}

#[allow(clippy::too_many_lines)]
pub(crate) fn parse_rich_paragraphs(
    sp_body: &str,
    theme: &PptxThemeColors,
    ph_type: Option<&str>,
    tx_styles: &MasterTxStyles,
    rels: &HashMap<String, SheetRel>,
) -> Vec<PptxParagraph> {
    let Some(tx_body) = find_tag_blocks(sp_body, "txBody").into_iter().next() else {
        return Vec::new();
    };
    let def = match ph_type {
        Some("title" | "ctrtitle") => &tx_styles.title,
        Some(_) => &tx_styles.body,
        None => &tx_styles.other,
    };
    let mut out = Vec::new();
    let mut budget = 0usize;
    let mut auto_counters: HashMap<(usize, String), usize> = HashMap::new();

    for p_blk in find_tag_blocks(split_block(tx_body).1, "p") {
        let p_body = split_block(p_blk).1;
        let (ppr_attrs, ppr_body) = find_tag_blocks(p_body, "pPr")
            .into_iter()
            .next()
            .map_or(("", ""), split_block);
        let align = parse_align(find_attr(ppr_attrs, "algn")).to_string();
        let lvl = find_attr(ppr_attrs, "lvl")
            .and_then(|v| v.parse::<usize>().ok())
            .unwrap_or(0);
        let margin_left = parse_emu_pt(ppr_attrs, "marL");
        let indent = parse_emu_pt(ppr_attrs, "indent");
        let rtl = find_attr(ppr_attrs, "rtl")
            .is_some_and(|v| v == "1" || v == "true")
            .then_some(true);
        let (line_spacing_pct, line_spacing_pts) = parse_line_spacing(ppr_body);
        let space_before = parse_spacing(ppr_body, "spcBef");
        let space_after = parse_spacing(ppr_body, "spcAft");
        let tab_stops = parse_tab_stops(ppr_body);

        let bu_none = !find_tag_blocks(ppr_body, "buNone").is_empty();
        let bullet_color = if bu_none {
            None
        } else {
            find_tag_blocks(ppr_body, "buClr")
                .into_iter()
                .next()
                .and_then(|b| resolve_drawing_color(split_block(b).1, theme))
        };
        let list_marker = if bu_none {
            None
        } else if let Some(bc) = find_tag_blocks(ppr_body, "buChar").into_iter().next() {
            find_attr(split_block(bc).0, "char").map(str::to_string)
        } else if let Some(ba) = find_tag_blocks(ppr_body, "buAutoNum").into_iter().next() {
            let ba_attrs = split_block(ba).0;
            let num_type = find_attr(ba_attrs, "type").unwrap_or("arabicPeriod");
            let start_at = find_attr(ba_attrs, "startAt")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(1);
            let key = (lvl, num_type.to_string());
            let entry = auto_counters
                .entry(key)
                .or_insert(start_at.saturating_sub(1));
            *entry += 1;
            Some(format_autonum(num_type, *entry))
        } else {
            None
        };

        let mut runs = Vec::new();
        let mut full_text = String::new();
        for r_blk in find_tag_blocks(p_body, "r") {
            let r_body = split_block(r_blk).1;
            let t_raw = find_tag_blocks(r_body, "t")
                .into_iter()
                .next()
                .map_or("", |b| split_block(b).1);
            let text =
                decode_entities_bounded(t_raw, &mut budget).unwrap_or_else(|_| t_raw.to_string());
            if text.is_empty() {
                continue;
            }
            let (rpr_attrs, rpr_body) = find_tag_blocks(r_body, "rPr")
                .into_iter()
                .next()
                .map_or(("", ""), split_block);
            let (hyperlink, dest_slide_path) = resolve_hlink(rpr_body, rels);
            let is_link = hyperlink.is_some() || dest_slide_path.is_some();
            let font_size = find_attr(rpr_attrs, "sz")
                .and_then(|s| s.parse::<f64>().ok())
                .map_or(def.font_size, |sz| sz / 100.0);
            let bold = find_attr(rpr_attrs, "b").map_or(def.bold, |b| b == "1" || b == "true");
            let italic = find_attr(rpr_attrs, "i")
                .is_some_and(|v| v == "1" || v == "true")
                .then_some(true);
            let explicit_u = find_attr(rpr_attrs, "u");
            let underline = if let Some(u) = explicit_u {
                (u != "none").then_some(true)
            } else {
                is_link.then_some(true)
            };
            let strike = find_attr(rpr_attrs, "strike")
                .is_some_and(|v| v != "noStrike")
                .then_some(true);
            let baseline = find_attr(rpr_attrs, "baseline")
                .and_then(|v| v.parse::<f64>().ok())
                .filter(|v| *v != 0.0);
            let font_family = parse_typeface(rpr_body, "latin");
            let east_asia_font = parse_typeface(rpr_body, "ea");
            let cs_font = parse_typeface(rpr_body, "cs");
            let color = resolve_drawing_color(rpr_body, theme).unwrap_or_else(|| {
                if is_link {
                    "#2563eb".to_string()
                } else {
                    def.color.clone()
                }
            });
            full_text.push_str(&text);
            runs.push(PptxRun {
                text,
                font_size,
                bold,
                italic,
                underline,
                strike,
                baseline,
                font_family,
                east_asia_font,
                cs_font,
                color,
                hyperlink,
                dest_slide_path,
                dest_slide_index: None,
            });
        }
        if runs.is_empty() {
            continue;
        }
        let first = &runs[0];
        out.push(PptxParagraph {
            text: full_text,
            font_size: first.font_size,
            bold: first.bold,
            color: first.color.clone(),
            align,
            runs: Some(runs),
            list_marker,
            bullet_color,
            margin_left,
            indent,
            line_spacing_pct,
            line_spacing_pts,
            space_before,
            space_after,
            tab_stops,
            rtl,
        });
    }
    out
}
