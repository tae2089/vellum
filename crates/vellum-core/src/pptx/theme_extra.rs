//! PPTX `p:clrMap` / `p:clrMapOvr`, `a:fontScheme` helpers, and rich slide backgrounds.

use std::collections::HashMap;

use crate::pptx::slide_types::PptxPictureTile;
use crate::pptx::text::xml::{body, children};
use crate::pptx::theme::color::blend;
use crate::pptx::theme::{
    PptxThemeColors, parse_gradient_fill, parse_picture_tile, resolve_drawing_color, split_block,
};
use crate::pptx::types::{PptxGradientFill, PptxPatternFill};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::{attr_value, find_attr};

const CLR_MAP_KEYS: [&str; 12] = [
    "bg1", "tx1", "bg2", "tx2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6",
    "hlink", "folHlink",
];

fn apply_map_attrs(theme: &mut PptxThemeColors, attrs: &str) {
    for key in CLR_MAP_KEYS {
        if let Some(target) = find_attr(attrs, key) {
            let t = target.trim().to_ascii_lowercase();
            if !t.is_empty() {
                theme.color_map.insert(key.to_ascii_lowercase(), t);
            }
        }
    }
}

/// Applies `<p:clrMap .../>` from a slideMaster onto a cloned theme.
pub(crate) fn apply_master_clr_map(theme: &mut PptxThemeColors, master_xml: &str) {
    if let Some(blk) = find_tag_blocks(master_xml, "clrMap").into_iter().next() {
        apply_map_attrs(theme, split_block(blk).0);
    }
}

/// Applies `<p:clrMapOvr>` from a slideLayout or slide onto a cloned theme without mutating the parent.
#[must_use]
pub(crate) fn with_clr_map_override(
    master_base: &PptxThemeColors,
    parent: &PptxThemeColors,
    part_xml: &str,
) -> PptxThemeColors {
    let Some(ovr) = find_tag_blocks(part_xml, "clrMapOvr").into_iter().next() else {
        return parent.clone();
    };
    let body = split_block(ovr).1;
    if !find_tag_blocks(body, "masterClrMapping").is_empty() {
        return master_base.clone();
    }
    let Some(override_blk) = find_tag_blocks(body, "overrideClrMapping")
        .into_iter()
        .next()
    else {
        return parent.clone();
    };
    let mut cloned = master_base.clone();
    apply_map_attrs(&mut cloned, split_block(override_blk).0);
    cloned
}

/// Maps a BCP-47 language tag (e.g. `ja-JP`, `zh-CN`, `zh-TW`, `ko-KR`) to its OOXML script tag.
#[must_use]
pub(crate) fn lang_to_script(lang: &str) -> Option<&'static str> {
    let lower = lang.trim().to_ascii_lowercase();
    if lower.starts_with("ko") {
        Some("Hang")
    } else if lower.starts_with("ja") {
        Some("Jpan")
    } else if lower.starts_with("zh-tw")
        || lower.starts_with("zh-hk")
        || lower.starts_with("zh-hant")
    {
        Some("Hant")
    } else if lower.starts_with("zh") {
        Some("Hans")
    } else {
        None
    }
}

/// Resolves `+mj-*` / `+mn-*` theme font tokens with optional BCP-47 run language for EA scripts.
#[must_use]
pub(crate) fn resolve_font_token_for_lang(
    theme: &PptxThemeColors,
    raw: &str,
    lang: Option<&str>,
) -> Option<String> {
    let tf = raw.trim();
    if tf.is_empty() {
        return None;
    }
    if !tf.starts_with('+') {
        return Some(tf.to_string());
    }
    let script = lang.and_then(lang_to_script);
    match tf.to_ascii_lowercase().as_str() {
        "+mj-lt" => theme.major_font.clone(),
        "+mj-ea" => theme.resolve_ea_font(true, script).map(str::to_string),
        "+mj-cs" => theme.major_cs.clone(),
        "+mn-lt" => theme.minor_font.clone(),
        "+mn-ea" => theme.resolve_ea_font(false, script).map(str::to_string),
        "+mn-cs" => theme.minor_cs.clone(),
        _ => None,
    }
}

/// Resolves `+mj-*` / `+mn-*` theme font tokens to concrete font family names (#1677).
#[must_use]
pub(crate) fn resolve_font_token(theme: &PptxThemeColors, raw: &str) -> Option<String> {
    resolve_font_token_for_lang(theme, raw, None)
}

fn pattern_fg_ratio(preset: &str) -> f64 {
    let p = preset.to_ascii_lowercase();
    if let Some(rest) = p.strip_prefix("pct")
        && let Ok(n) = rest.parse::<f64>()
    {
        return (n / 100.0).clamp(0.0, 1.0);
    }
    if p.starts_with("dk") {
        0.55
    } else if p.starts_with("lt") || p.starts_with("nar") || p.starts_with("dash") {
        0.25
    } else if p.starts_with("wd") || p.contains("grid") || p.contains("cross") {
        0.35
    } else {
        0.5
    }
}

#[must_use]
pub fn parse_pattern_fill(
    patt_xml: &str,
    theme: &PptxThemeColors,
) -> Option<(String, PptxPatternFill)> {
    let (attrs, body) = split_block(patt_xml);
    let preset = find_attr(attrs, "prst").unwrap_or("pct50").to_string();
    let fg_color = find_tag_blocks(body, "fgClr")
        .into_iter()
        .next()
        .and_then(|b| resolve_drawing_color(split_block(b).1, theme))
        .unwrap_or_else(|| theme.get("dk1").unwrap_or("#0f172a").to_string());
    let bg_color = find_tag_blocks(body, "bgClr")
        .into_iter()
        .next()
        .and_then(|b| resolve_drawing_color(split_block(b).1, theme))
        .unwrap_or_else(|| theme.get("lt1").unwrap_or("#ffffff").to_string());
    let blended = blend(&fg_color, &bg_color, pattern_fg_ratio(&preset));
    Some((
        blended,
        PptxPatternFill {
            preset,
            fg_color,
            bg_color,
        },
    ))
}

type Background = (Option<String>, Option<PptxGradientFill>, Option<String>);

fn first<'a>(xml: &'a str, name: &str) -> Option<&'a str> {
    find_tag_blocks(xml, name).into_iter().next()
}

/// The fill of a `p:bgPr` or of a theme style entry.
fn background_fill(
    xml: &str,
    theme: &PptxThemeColors,
    rels: &HashMap<String, SheetRel>,
) -> Option<Background> {
    if first(xml, "noFill").is_some() {
        return None;
    }
    let embedded = first(xml, "blipFill")
        .and_then(|fill| first(fill, "blip"))
        .and_then(|blip| attr_value(split_block(blip).0, "r:embed"))
        .and_then(|id| rels.get(&id))
        .filter(|rel| !rel.is_external);
    if let Some(rel) = embedded {
        return Some((None, None, Some(rel.target.clone())));
    }
    if let Some(solid) = first(xml, "solidFill") {
        let color = resolve_drawing_color(split_block(solid).1, theme)?;
        return Some((Some(color), None, None));
    }
    if let Some(gradient) = first(xml, "gradFill").and_then(|g| parse_gradient_fill(g, theme)) {
        let color = gradient.stops.first().map(|s| s.color.clone());
        return Some((color, Some(gradient), None));
    }
    let pattern = first(xml, "pattFill").and_then(|p| parse_pattern_fill(p, theme))?;
    Some((Some(pattern.0), None, None))
}

/// Entry `index` of the theme's fill styles; from 1001 on, of its background fill styles.
fn theme_fill(scheme: &str, index: usize) -> Option<&str> {
    let (list, start) = if index >= 1001 {
        ("bgFillStyleLst", 1001)
    } else {
        ("fillStyleLst", 1)
    };
    let entries = children(body(first(scheme, list)?));
    entries.get(index.checked_sub(start)?).map(|entry| entry.1)
}

/// The background a `p:bg` states, directly or through the theme entry its `p:bgRef` names.
#[must_use]
pub(crate) fn parse_slide_background_rich(
    part_xml: &str,
    theme: &PptxThemeColors,
    rels: &HashMap<String, SheetRel>,
) -> (Option<String>, Option<PptxGradientFill>, Option<String>) {
    let Some(bg) = first(part_xml, "bg") else {
        return (None, None, None);
    };
    if let Some(properties) = first(bg, "bgPr") {
        return background_fill(split_block(properties).1, theme, rels).unwrap_or_default();
    }
    let Some(reference) = first(bg, "bgRef") else {
        return (None, None, None);
    };
    let (attrs, inner) = split_block(reference);
    let color = resolve_drawing_color(inner, theme);
    let entry = find_attr(attrs, "idx")
        .and_then(|v| v.parse::<usize>().ok())
        .and_then(|index| theme_fill(&theme.format_scheme, index));
    let styled = entry.and_then(|entry| {
        let mut themed = theme.clone();
        if let Some(color) = &color {
            themed.colors.insert("phclr".to_string(), color.clone());
        }
        // The pictures of theme entries are related to the theme part, not to this one.
        background_fill(entry, &themed, &theme.format_rels)
    });
    styled.unwrap_or((color, None, None))
}

/// The `a:tile` of a picture background, stated by the part itself.
#[must_use]
pub fn parse_background_tile(part_xml: &str) -> Option<PptxPictureTile> {
    let properties = first(first(part_xml, "bg")?, "bgPr")?;
    parse_picture_tile(first(properties, "blipFill")?)
}
