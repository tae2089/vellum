//! PPTX `p:clrMap` / `p:clrMapOvr`, `a:fontScheme` helpers, and rich slide backgrounds.

use std::collections::HashMap;

use crate::pptx::theme::{
    PptxThemeColors, parse_gradient_fill, resolve_drawing_color, split_block,
};
use crate::pptx::types::{PptxGradientFill, PptxPatternFill};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::find_attr;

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

/// Resolves `+mj-*` / `+mn-*` theme font tokens to concrete font family names (#1677).
#[must_use]
pub(crate) fn resolve_font_token(theme: &PptxThemeColors, raw: &str) -> Option<String> {
    let tf = raw.trim();
    if tf.is_empty() {
        return None;
    }
    if !tf.starts_with('+') {
        return Some(tf.to_string());
    }
    match tf.to_ascii_lowercase().as_str() {
        "+mj-lt" => theme.major_font.clone(),
        "+mj-ea" => theme.major_ea.clone(),
        "+mj-cs" => theme.major_cs.clone(),
        "+mn-lt" => theme.minor_font.clone(),
        "+mn-ea" => theme.minor_ea.clone(),
        "+mn-cs" => theme.minor_cs.clone(),
        _ => None,
    }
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

#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn blend_colors(fg: &str, bg: &str, ratio: f64) -> String {
    let (fr, fgr, fb) = crate::pptx::theme::parse_hex_rgb(fg).unwrap_or((128, 128, 128));
    let (br, bgr, bb) = crate::pptx::theme::parse_hex_rgb(bg).unwrap_or((255, 255, 255));
    let mix = |a: u8, b: u8| (f64::from(a) * ratio + f64::from(b) * (1.0 - ratio)).round() as u8;
    format!(
        "#{:02x}{:02x}{:02x}",
        mix(fr, br),
        mix(fgr, bgr),
        mix(fb, bb)
    )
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
        .unwrap_or_else(|| "#000000".to_string());
    let bg_color = find_tag_blocks(body, "bgClr")
        .into_iter()
        .next()
        .and_then(|b| resolve_drawing_color(split_block(b).1, theme))
        .unwrap_or_else(|| "#ffffff".to_string());
    let blended = blend_colors(&fg_color, &bg_color, pattern_fg_ratio(&preset));
    Some((
        blended,
        PptxPatternFill {
            preset,
            fg_color,
            bg_color,
        },
    ))
}

/// Parses `<a:bgPr>` (gradient, solid, or blipFill image) and `<a:bgRef>` backgrounds.
#[must_use]
pub(crate) fn parse_slide_background_rich(
    part_xml: &str,
    theme: &PptxThemeColors,
    rels: &HashMap<String, SheetRel>,
) -> (Option<String>, Option<PptxGradientFill>, Option<String>) {
    let Some(bg_blk) = find_tag_blocks(part_xml, "bg").into_iter().next() else {
        return (None, None, None);
    };
    let (_, bg_body) = split_block(bg_blk);
    if let Some(bg_pr) = find_tag_blocks(bg_body, "bgPr").into_iter().next() {
        let (_, pr_body) = split_block(bg_pr);
        if let Some(grad_blk) = find_tag_blocks(pr_body, "gradFill").into_iter().next()
            && let Some(grad) = parse_gradient_fill(grad_blk, theme)
        {
            let first = grad.stops.first().map(|s| s.color.clone());
            return (first, Some(grad), None);
        }
        if let Some(solid_blk) = find_tag_blocks(pr_body, "solidFill").into_iter().next() {
            return (
                resolve_drawing_color(split_block(solid_blk).1, theme),
                None,
                None,
            );
        }
        if let Some(bf) = find_tag_blocks(pr_body, "blipFill").into_iter().next()
            && let Some(blip) = find_tag_blocks(split_block(bf).1, "blip")
                .into_iter()
                .next()
            && let Some(rid) = {
                let a = split_block(blip).0;
                find_attr(a, "r:embed").or_else(|| find_attr(a, "embed"))
            }
            && let Some(rel) = rels.get(rid)
            && !rel.is_external
        {
            return (None, None, Some(rel.target.clone()));
        }
    }
    if let Some(bg_ref) = find_tag_blocks(bg_body, "bgRef").into_iter().next() {
        let color = resolve_drawing_color(split_block(bg_ref).1, theme);
        return (color, None, None);
    }
    (None, None, None)
}
