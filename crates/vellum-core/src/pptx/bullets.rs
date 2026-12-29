//! PPTX symbol bullet mapping, 9-level list styles (`a:lstStyle`), and `a14:m` math extraction.

use std::collections::HashMap;

use crate::pptx::theme::{PptxThemeColors, resolve_drawing_color, split_block};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::{decode_entities_bounded, find_attr};

pub(crate) const UNRESOLVED_BLIP_WARNING: &str =
    "PPTX picture bullet (a:buBlip) could not be resolved; using fallback bullet.";
pub(crate) const UNSUPPORTED_MATH_WARNING: &str =
    "PPTX math (a14:m) could not be converted; using fallback text.";

pub(crate) use crate::pptx::symbol_bullets::map_symbol_bullet_char;

#[derive(Debug, Clone, Default)]
#[allow(clippy::struct_excessive_bools)]
pub(crate) struct PptxLevelStyle {
    pub font_size: Option<f64>,
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub color: Option<String>,
    pub font_family: Option<String>,
    pub east_asia_font: Option<String>,
    pub cs_font: Option<String>,
    pub align: Option<String>,
    pub margin_left: Option<f64>,
    pub indent: Option<f64>,
    pub bu_none: Option<bool>,
    pub bu_char: Option<String>,
    pub bu_auto_num: Option<(String, usize)>,
    pub bu_font: Option<String>,
    pub bu_font_tx: bool,
    pub bu_clr: Option<String>,
    pub bu_clr_tx: bool,
    pub bu_sz_pct: Option<f64>,
    pub bu_sz_pts: Option<f64>,
    pub bu_sz_tx: bool,
    pub bu_blip_path: Option<String>,
    pub bu_blip_missing: bool,
}

impl PptxLevelStyle {
    pub(crate) fn merge_from(&mut self, over: &Self) {
        if over.font_size.is_some() {
            self.font_size = over.font_size;
        }
        if over.bold.is_some() {
            self.bold = over.bold;
        }
        if over.italic.is_some() {
            self.italic = over.italic;
        }
        if over.color.is_some() {
            self.color.clone_from(&over.color);
        }
        if over.font_family.is_some() {
            self.font_family.clone_from(&over.font_family);
        }
        if over.east_asia_font.is_some() {
            self.east_asia_font.clone_from(&over.east_asia_font);
        }
        if over.cs_font.is_some() {
            self.cs_font.clone_from(&over.cs_font);
        }
        if over.align.is_some() {
            self.align.clone_from(&over.align);
        }
        if over.margin_left.is_some() {
            self.margin_left = over.margin_left;
        }
        if over.indent.is_some() {
            self.indent = over.indent;
        }
        if over.bu_none == Some(true) {
            self.bu_none = Some(true);
            self.bu_char = None;
            self.bu_auto_num = None;
            self.bu_blip_path = None;
            self.bu_blip_missing = false;
        } else if over.bu_blip_path.is_some() || over.bu_blip_missing {
            self.bu_none = Some(false);
            self.bu_char = None;
            self.bu_auto_num = None;
            self.bu_blip_path.clone_from(&over.bu_blip_path);
            self.bu_blip_missing = over.bu_blip_missing;
        } else if over.bu_char.is_some() {
            self.bu_none = Some(false);
            self.bu_char.clone_from(&over.bu_char);
            self.bu_auto_num = None;
            self.bu_blip_path = None;
            self.bu_blip_missing = false;
        } else if over.bu_auto_num.is_some() {
            self.bu_none = Some(false);
            self.bu_auto_num.clone_from(&over.bu_auto_num);
            self.bu_char = None;
            self.bu_blip_path = None;
            self.bu_blip_missing = false;
        }
        if over.bu_font_tx {
            self.bu_font = None;
            self.bu_font_tx = true;
        } else if over.bu_font.is_some() {
            self.bu_font.clone_from(&over.bu_font);
            self.bu_font_tx = false;
        }
        if over.bu_clr_tx {
            self.bu_clr = None;
            self.bu_clr_tx = true;
        } else if over.bu_clr.is_some() {
            self.bu_clr.clone_from(&over.bu_clr);
            self.bu_clr_tx = false;
        }
        if over.bu_sz_tx {
            self.bu_sz_pct = None;
            self.bu_sz_pts = None;
            self.bu_sz_tx = true;
        } else if over.bu_sz_pts.is_some() {
            self.bu_sz_pts = over.bu_sz_pts;
            self.bu_sz_pct = None;
            self.bu_sz_tx = false;
        } else if over.bu_sz_pct.is_some() {
            self.bu_sz_pct = over.bu_sz_pct;
            self.bu_sz_pts = None;
            self.bu_sz_tx = false;
        }
    }
}

pub(crate) fn parse_ppr_style(
    ppr_attrs: &str,
    ppr_body: &str,
    theme: &PptxThemeColors,
    rels: &HashMap<String, SheetRel>,
) -> PptxLevelStyle {
    let mut s = PptxLevelStyle::default();
    if let Some(a) = find_attr(ppr_attrs, "algn") {
        s.align = Some(
            match a {
                "ctr" => "center",
                "r" => "right",
                "just" | "justLow" => "justify",
                "dist" | "thaiDist" => "distributed",
                _ => "left",
            }
            .to_string(),
        );
    }
    s.margin_left = find_attr(ppr_attrs, "marL")
        .and_then(|v| v.parse::<f64>().ok())
        .map(|v| v / 12_700.0);
    s.indent = find_attr(ppr_attrs, "indent")
        .and_then(|v| v.parse::<f64>().ok())
        .map(|v| v / 12_700.0);
    if !find_tag_blocks(ppr_body, "buNone").is_empty() {
        s.bu_none = Some(true);
    } else if let Some(bb) = find_tag_blocks(ppr_body, "buBlip").into_iter().next() {
        let embed = find_tag_blocks(split_block(bb).1, "blip")
            .into_iter()
            .next()
            .and_then(|b| {
                let a = split_block(b).0;
                find_attr(a, "r:embed").or_else(|| find_attr(a, "embed"))
            });
        if let Some(rid) = embed
            && let Some(rel) = rels.get(rid)
            && !rel.is_external
            && !rel.target.contains(':')
        {
            s.bu_blip_path = Some(rel.target.clone());
        } else {
            s.bu_blip_missing = true;
        }
    } else if let Some(bc) = find_tag_blocks(ppr_body, "buChar").into_iter().next() {
        s.bu_char = find_attr(split_block(bc).0, "char").map(str::to_string);
    } else if let Some(ba) = find_tag_blocks(ppr_body, "buAutoNum").into_iter().next() {
        let a = split_block(ba).0;
        let t = find_attr(a, "type").unwrap_or("arabicPeriod").to_string();
        let start = find_attr(a, "startAt")
            .and_then(|v| v.parse::<usize>().ok())
            .unwrap_or(1)
            .clamp(1, 32_767);
        s.bu_auto_num = Some((t, start));
    }
    if !find_tag_blocks(ppr_body, "buFontTx").is_empty() {
        s.bu_font_tx = true;
    } else if let Some(bf) = find_tag_blocks(ppr_body, "buFont").into_iter().next() {
        s.bu_font = find_attr(split_block(bf).0, "typeface")
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_string);
    }
    if !find_tag_blocks(ppr_body, "buClrTx").is_empty() {
        s.bu_clr_tx = true;
    } else if let Some(bc) = find_tag_blocks(ppr_body, "buClr").into_iter().next() {
        s.bu_clr = resolve_drawing_color(split_block(bc).1, theme);
    }
    if !find_tag_blocks(ppr_body, "buSzTx").is_empty() {
        s.bu_sz_tx = true;
    } else if let Some(bs) = find_tag_blocks(ppr_body, "buSzPts").into_iter().next() {
        s.bu_sz_pts = find_attr(split_block(bs).0, "val")
            .and_then(|v| v.parse::<f64>().ok())
            .map(|v| (v / 100.0).clamp(1.0, 4000.0));
    } else if let Some(bs) = find_tag_blocks(ppr_body, "buSzPct").into_iter().next() {
        s.bu_sz_pct = find_attr(split_block(bs).0, "val")
            .and_then(|v| v.parse::<f64>().ok())
            .map(|v| (v / 100_000.0).clamp(0.25, 4.0));
    }
    if let Some(dr) = find_tag_blocks(ppr_body, "defRPr").into_iter().next() {
        let (da, db) = split_block(dr);
        s.font_size = find_attr(da, "sz")
            .and_then(|v| v.parse::<f64>().ok())
            .map(|v| v / 100.0);
        s.bold = find_attr(da, "b").map(|v| v == "1" || v == "true");
        s.italic = find_attr(da, "i").map(|v| v == "1" || v == "true");
        s.color = resolve_drawing_color(db, theme);
        s.font_family = find_tag_blocks(db, "latin")
            .into_iter()
            .next()
            .and_then(|b| find_attr(split_block(b).0, "typeface"))
            .and_then(|tf| theme.resolve_font_token(tf));
        s.east_asia_font = find_tag_blocks(db, "ea")
            .into_iter()
            .next()
            .and_then(|b| find_attr(split_block(b).0, "typeface"))
            .and_then(|tf| theme.resolve_font_token(tf));
        s.cs_font = find_tag_blocks(db, "cs")
            .into_iter()
            .next()
            .and_then(|b| find_attr(split_block(b).0, "typeface"))
            .and_then(|tf| theme.resolve_font_token(tf));
    }
    s
}

pub(crate) fn parse_lst_style(
    xml: &str,
    theme: &PptxThemeColors,
    rels: &HashMap<String, SheetRel>,
) -> HashMap<i8, PptxLevelStyle> {
    let mut map = HashMap::new();
    if let Some(def) = find_tag_blocks(xml, "defPPr").into_iter().next() {
        let (a, b) = split_block(def);
        map.insert(-1, parse_ppr_style(a, b, theme, rels));
    }
    for lvl in 1i8..=9 {
        let tag = format!("lvl{lvl}pPr");
        if let Some(blk) = find_tag_blocks(xml, &tag).into_iter().next() {
            let (a, b) = split_block(blk);
            map.insert(lvl - 1, parse_ppr_style(a, b, theme, rels));
        }
    }
    map
}

pub(crate) fn apply_level_map(
    base: &mut PptxLevelStyle,
    map: &HashMap<i8, PptxLevelStyle>,
    lvl: i8,
) {
    if let Some(def) = map.get(&-1) {
        base.merge_from(def);
    }
    if let Some(spec) = map.get(&lvl) {
        base.merge_from(spec);
    }
}

/// Converts simple OMML (`m:oMath` / `a14:m`) XML to plain text; returns `None` for matrices/unsupported tags.
pub(crate) fn format_omml_plain(xml: &str, budget: &mut usize) -> Option<String> {
    let omath = find_tag_blocks(xml, "oMath").into_iter().next()?;
    let body = split_block(omath).1;
    // Reject complex matrix/nary/eqArr structures so mc:Fallback + warning is used (#1679).
    for unsupported in ["<m:m>", "<m:m ", "<m:eqArr", "<m:nary", "<m:d>"] {
        if body.contains(unsupported) {
            return None;
        }
    }
    let mut out = String::new();
    for (tag, blk) in crate::docx::paragraphs::direct_inline_children(body) {
        let inner = split_block(blk).1;
        match tag {
            "f" => {
                let num = find_tag_blocks(inner, "num")
                    .into_iter()
                    .next()
                    .map_or(String::new(), |n| {
                        collect_math_text(split_block(n).1, budget)
                    });
                let den = find_tag_blocks(inner, "den")
                    .into_iter()
                    .next()
                    .map_or(String::new(), |d| {
                        collect_math_text(split_block(d).1, budget)
                    });
                out.push('(');
                out.push_str(&num);
                out.push('/');
                out.push_str(&den);
                out.push(')');
            }
            "r" => out.push_str(&collect_math_text(inner, budget)),
            _ => {
                let t = collect_math_text(inner, budget);
                out.push_str(&t);
            }
        }
    }
    (!out.is_empty()).then_some(out)
}

fn collect_math_text(xml: &str, budget: &mut usize) -> String {
    let mut s = String::new();
    for t in find_tag_blocks(xml, "t") {
        let raw = split_block(t).1;
        s.push_str(&decode_entities_bounded(raw, budget).unwrap_or_else(|_| raw.to_string()));
    }
    s
}
