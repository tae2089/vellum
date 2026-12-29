//! PPTX paragraph property parsers, autonumber formatting, hyperlinks, and bodyPr helpers.

use std::collections::HashMap;

use crate::pptx::shapes_geom::parse_emu_pt;
use crate::pptx::theme::{PptxThemeColors, split_block};
use crate::pptx::types::{PptxBodyText, PptxBoxInsets, PptxTabStop};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::find_attr;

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

pub(crate) fn format_autonum(kind: &str, n: usize) -> String {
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

pub(crate) fn parse_spacing(parent_body: &str, tag: &str) -> Option<f64> {
    let blk = find_tag_blocks(parent_body, tag).into_iter().next()?;
    let pts = find_tag_blocks(split_block(blk).1, "spcPts")
        .into_iter()
        .next()?;
    find_attr(split_block(pts).0, "val")
        .and_then(|v| v.parse::<f64>().ok())
        .map(|v| v / 100.0)
}

pub(crate) fn parse_line_spacing(ppr_body: &str) -> (Option<f64>, Option<f64>) {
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

pub(crate) fn parse_tab_stops(ppr_body: &str) -> Option<Vec<PptxTabStop>> {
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

pub(crate) fn resolve_hlink(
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

pub(crate) fn parse_typeface(rpr_body: &str, tag: &str, theme: &PptxThemeColors) -> Option<String> {
    let blk = find_tag_blocks(rpr_body, tag).into_iter().next()?;
    let tf = find_attr(split_block(blk).0, "typeface")?;
    theme.resolve_font_token(tf)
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
    let (l, t, r, b) = (
        parse_emu_pt(attrs, "lIns"),
        parse_emu_pt(attrs, "tIns"),
        parse_emu_pt(attrs, "rIns"),
        parse_emu_pt(attrs, "bIns"),
    );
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
    let body_text = find_tag_blocks(inner, "prstTxWarp")
        .into_iter()
        .next()
        .and_then(|w| find_attr(split_block(w).0, "prst"))
        .filter(|p| *p != "textNoShape")
        .map(|p| PptxBodyText {
            warp_preset: Some(p.to_string()),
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
