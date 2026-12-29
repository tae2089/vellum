//! PPTX theme color/font parsing, DrawingML color transforms, and fills/backgrounds (#3883).

use std::collections::HashMap;

use crate::pptx::types::{PptxGradientFill, PptxGradientStop, PptxPatternFill};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::find_attr;

#[derive(Debug, Clone, Default)]
pub struct PptxThemeColors {
    pub colors: HashMap<String, String>,
    pub major_font: Option<String>,
    pub minor_font: Option<String>,
}

impl PptxThemeColors {
    #[must_use]
    pub fn with_defaults() -> Self {
        let mut colors = HashMap::new();
        for (k, v) in [
            ("dk1", "#000000"),
            ("tx1", "#000000"),
            ("lt1", "#ffffff"),
            ("bg1", "#ffffff"),
            ("dk2", "#1f2937"),
            ("tx2", "#1f2937"),
            ("lt2", "#f3f4f6"),
            ("bg2", "#f3f4f6"),
            ("accent1", "#2563eb"),
            ("accent2", "#dc2626"),
            ("accent3", "#059669"),
            ("accent4", "#d97706"),
            ("accent5", "#7c3aed"),
            ("accent6", "#0891b2"),
            ("hlink", "#1d4ed8"),
            ("folhlink", "#6d28d9"),
        ] {
            colors.insert(k.to_string(), v.to_string());
        }
        Self {
            colors,
            major_font: None,
            minor_font: None,
        }
    }

    #[must_use]
    pub fn get(&self, name: &str) -> Option<&str> {
        let lower = name.trim().to_ascii_lowercase();
        let key = match lower.as_str() {
            "bg1" => "lt1",
            "bg2" => "lt2",
            "tx1" => "dk1",
            "tx2" => "dk2",
            other => other,
        };
        self.colors
            .get(key)
            .or_else(|| self.colors.get(&lower))
            .map(String::as_str)
    }
}

pub(crate) fn split_block(block: &str) -> (&str, &str) {
    let Some(gt) = block.find('>') else {
        return ("", "");
    };
    let head = &block[..gt];
    let self_close = head.ends_with('/');
    let head_clean = head.strip_suffix('/').unwrap_or(head);
    let attrs = head_clean
        .find(|c: char| c.is_ascii_whitespace())
        .map_or("", |i| &head_clean[i..]);
    if self_close {
        return (attrs, "");
    }
    let rest = &block[gt + 1..];
    let body = rest.rfind("</").map_or("", |end| &rest[..end]);
    (attrs, body)
}

fn parse_hex_rgb(hex: &str) -> Option<(u8, u8, u8)> {
    let h = hex.trim().trim_start_matches('#');
    if h.len() != 6 {
        return None;
    }
    let r = u8::from_str_radix(&h[0..2], 16).ok()?;
    let g = u8::from_str_radix(&h[2..4], 16).ok()?;
    let b = u8::from_str_radix(&h[4..6], 16).ok()?;
    Some((r, g, b))
}

#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn to_hex(r: f64, g: f64, b: f64) -> String {
    let byte = |v: f64| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    format!("#{:02x}{:02x}{:02x}", byte(r), byte(g), byte(b))
}

#[allow(clippy::many_single_char_names)]
fn rgb_to_hsl(r: f64, g: f64, b: f64) -> (f64, f64, f64) {
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let l = f64::midpoint(max, min);
    let d = max - min;
    if d == 0.0 {
        return (0.0, 0.0, l);
    }
    let s = if l > 0.5 {
        d / (2.0 - max - min)
    } else {
        d / (max + min)
    };
    let h = if (max - r).abs() < f64::EPSILON {
        ((g - b) / d + if g < b { 6.0 } else { 0.0 }) / 6.0
    } else if (max - g).abs() < f64::EPSILON {
        ((b - r) / d + 2.0) / 6.0
    } else {
        ((r - g) / d + 4.0) / 6.0
    };
    (h, s, l)
}

fn hue2rgb(p: f64, q: f64, mut t: f64) -> f64 {
    if t < 0.0 {
        t += 1.0;
    }
    if t > 1.0 {
        t -= 1.0;
    }
    if t < 1.0 / 6.0 {
        return p + (q - p) * 6.0 * t;
    }
    if t < 0.5 {
        return q;
    }
    if t < 2.0 / 3.0 {
        return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
    }
    p
}

#[allow(clippy::many_single_char_names)]
fn hsl_to_rgb(h: f64, s: f64, l: f64) -> (f64, f64, f64) {
    if s == 0.0 {
        return (l, l, l);
    }
    let q = if l < 0.5 {
        l * (1.0 + s)
    } else {
        l + s - l * s
    };
    let p = 2.0 * l - q;
    (
        hue2rgb(p, q, h + 1.0 / 3.0),
        hue2rgb(p, q, h),
        hue2rgb(p, q, h - 1.0 / 3.0),
    )
}

fn parse_pct(raw: Option<&str>) -> Option<f64> {
    let s = raw?.trim();
    if let Some(p) = s.strip_suffix('%') {
        return p.parse::<f64>().ok().map(|v| v / 100.0);
    }
    s.parse::<f64>().ok().map(|v| v / 100_000.0)
}

#[allow(clippy::many_single_char_names)]
fn apply_color_transforms(hex: &str, body: &str) -> String {
    let Some((ri, gi, bi)) = parse_hex_rgb(hex) else {
        return hex.to_string();
    };
    let mut r = f64::from(ri) / 255.0;
    let mut g = f64::from(gi) / 255.0;
    let mut b = f64::from(bi) / 255.0;
    let lum_mod = find_tag_blocks(body, "lumMod")
        .into_iter()
        .next()
        .and_then(|blk| parse_pct(find_attr(split_block(blk).0, "val")));
    let lum_off = find_tag_blocks(body, "lumOff")
        .into_iter()
        .next()
        .and_then(|blk| parse_pct(find_attr(split_block(blk).0, "val")));
    if lum_mod.is_some() || lum_off.is_some() {
        let (h, s, mut l) = rgb_to_hsl(r, g, b);
        if let Some(m) = lum_mod {
            l *= m;
        }
        if let Some(o) = lum_off {
            l += o;
        }
        let rgb = hsl_to_rgb(h, s, l.clamp(0.0, 1.0));
        r = rgb.0;
        g = rgb.1;
        b = rgb.2;
    }
    if let Some(tint) = find_tag_blocks(body, "tint")
        .into_iter()
        .next()
        .and_then(|blk| parse_pct(find_attr(split_block(blk).0, "val")))
    {
        r = r * tint + (1.0 - tint);
        g = g * tint + (1.0 - tint);
        b = b * tint + (1.0 - tint);
    }
    if let Some(shade) = find_tag_blocks(body, "shade")
        .into_iter()
        .next()
        .and_then(|blk| parse_pct(find_attr(split_block(blk).0, "val")))
    {
        r *= shade;
        g *= shade;
        b *= shade;
    }
    to_hex(r, g, b)
}

#[must_use]
pub fn resolve_drawing_color(xml: &str, theme: &PptxThemeColors) -> Option<String> {
    if let Some(blk) = find_tag_blocks(xml, "srgbClr").into_iter().next() {
        let (attrs, body) = split_block(blk);
        let val = find_attr(attrs, "val")?;
        let base = format!("#{}", val.trim().to_ascii_lowercase());
        return Some(if body.is_empty() {
            base
        } else {
            apply_color_transforms(&base, body)
        });
    }
    if let Some(blk) = find_tag_blocks(xml, "schemeClr").into_iter().next() {
        let (attrs, body) = split_block(blk);
        let val = find_attr(attrs, "val")?;
        let base = theme.get(val)?;
        return Some(if body.is_empty() {
            base.to_string()
        } else {
            apply_color_transforms(base, body)
        });
    }
    if let Some(blk) = find_tag_blocks(xml, "sysClr").into_iter().next() {
        let (attrs, body) = split_block(blk);
        let val = find_attr(attrs, "lastClr")?;
        let base = format!("#{}", val.trim().to_ascii_lowercase());
        return Some(if body.is_empty() {
            base
        } else {
            apply_color_transforms(&base, body)
        });
    }
    None
}

#[must_use]
pub fn parse_theme_xml(xml: &str) -> PptxThemeColors {
    let mut theme = PptxThemeColors::with_defaults();
    if let Some(clr_scheme) = find_tag_blocks(xml, "clrScheme").into_iter().next() {
        let (_, body) = split_block(clr_scheme);
        for name in [
            "dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5",
            "accent6", "hlink", "folHlink",
        ] {
            if let Some(entry) = find_tag_blocks(body, name).into_iter().next()
                && let Some(hex) = resolve_drawing_color(split_block(entry).1, &theme)
            {
                theme.colors.insert(name.to_ascii_lowercase(), hex);
            }
        }
    }
    if let Some(maj) = find_tag_blocks(xml, "majorFont").into_iter().next()
        && let Some(latin) = find_tag_blocks(split_block(maj).1, "latin")
            .into_iter()
            .next()
    {
        theme.major_font = find_attr(split_block(latin).0, "typeface").map(str::to_string);
    }
    if let Some(min) = find_tag_blocks(xml, "minorFont").into_iter().next()
        && let Some(latin) = find_tag_blocks(split_block(min).1, "latin")
            .into_iter()
            .next()
    {
        theme.minor_font = find_attr(split_block(latin).0, "typeface").map(str::to_string);
    }
    theme
}

#[must_use]
pub fn parse_gradient_fill(grad_xml: &str, theme: &PptxThemeColors) -> Option<PptxGradientFill> {
    let (_, body) = split_block(grad_xml);
    let mut stops = Vec::new();
    for gs in find_tag_blocks(body, "gs") {
        let (attrs, gs_body) = split_block(gs);
        let pos = parse_pct(find_attr(attrs, "pos"))
            .unwrap_or(0.0)
            .clamp(0.0, 1.0);
        if let Some(color) = resolve_drawing_color(gs_body, theme) {
            stops.push(PptxGradientStop { pos, color });
        }
    }
    if stops.is_empty() {
        return None;
    }
    stops.sort_by(|a, b| a.pos.total_cmp(&b.pos));
    let angle_deg = find_tag_blocks(body, "lin")
        .into_iter()
        .next()
        .and_then(|l| find_attr(split_block(l).0, "ang"))
        .and_then(|a| a.parse::<f64>().ok())
        .map_or(0.0, |a| a / 60_000.0);
    Some(PptxGradientFill { angle_deg, stops })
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
    let (fr, fgr, fb) = parse_hex_rgb(fg).unwrap_or((128, 128, 128));
    let (br, bgr, bb) = parse_hex_rgb(bg).unwrap_or((255, 255, 255));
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

#[must_use]
pub fn parse_slide_background(
    part_xml: &str,
    theme: &PptxThemeColors,
) -> (Option<String>, Option<PptxGradientFill>) {
    let Some(bg_blk) = find_tag_blocks(part_xml, "bg").into_iter().next() else {
        return (None, None);
    };
    let (_, bg_body) = split_block(bg_blk);
    let Some(bg_pr) = find_tag_blocks(bg_body, "bgPr").into_iter().next() else {
        return (None, None);
    };
    let (_, pr_body) = split_block(bg_pr);
    if let Some(grad_blk) = find_tag_blocks(pr_body, "gradFill").into_iter().next()
        && let Some(grad) = parse_gradient_fill(grad_blk, theme)
    {
        let first = grad.stops.first().map(|s| s.color.clone());
        return (first, Some(grad));
    }
    if let Some(solid_blk) = find_tag_blocks(pr_body, "solidFill").into_iter().next() {
        return (resolve_drawing_color(split_block(solid_blk).1, theme), None);
    }
    (None, None)
}
