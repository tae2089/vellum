//! PPTX theme color/font parsing, DrawingML color transforms, and fills/backgrounds (#3883).

use std::collections::{HashMap, HashSet};

pub use crate::pptx::theme_extra::parse_pattern_fill;
use crate::pptx::types::{PptxGradientFill, PptxGradientStop};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::find_attr;

#[derive(Debug, Clone, Default)]
pub struct PptxThemeColors {
    pub colors: HashMap<String, String>,
    pub color_map: HashMap<String, String>,
    /// The slots the theme states itself; the others hold defaults.
    pub defined_slots: HashSet<String>,
    pub major_font: Option<String>,
    pub major_ea: Option<String>,
    pub major_cs: Option<String>,
    pub minor_font: Option<String>,
    pub minor_ea: Option<String>,
    pub minor_cs: Option<String>,
}

impl PptxThemeColors {
    #[must_use]
    pub fn with_defaults() -> Self {
        let mut colors = HashMap::new();
        for (k, v) in [
            ("dk1", "#0f172a"),
            ("tx1", "#0f172a"),
            ("lt1", "#ffffff"),
            ("bg1", "#ffffff"),
            ("dk2", "#1e293b"),
            ("tx2", "#1e293b"),
            ("lt2", "#f1f5f9"),
            ("bg2", "#f1f5f9"),
            ("accent1", "#2563eb"),
            ("accent2", "#f97316"),
            ("accent3", "#10b981"),
            ("accent4", "#8b5cf6"),
            ("accent5", "#06b6d4"),
            ("accent6", "#eab308"),
            ("hlink", "#2563eb"),
            ("folhlink", "#7c3aed"),
        ] {
            colors.insert(k.to_string(), v.to_string());
        }
        Self {
            colors,
            color_map: HashMap::new(),
            defined_slots: HashSet::new(),
            major_font: None,
            major_ea: None,
            major_cs: None,
            minor_font: None,
            minor_ea: None,
            minor_cs: None,
        }
    }

    #[must_use]
    pub fn resolve_font_token(&self, raw: &str) -> Option<String> {
        crate::pptx::theme_extra::resolve_font_token(self, raw)
    }

    /// The slot a colour name stands for, through the colour map of the slide.
    fn slot<'a>(&'a self, lower: &'a str) -> (&'a str, &'a str) {
        let mapped = self.color_map.get(lower).map_or(lower, String::as_str);
        let key = match mapped {
            "bg1" => "lt1",
            "bg2" => "lt2",
            "tx1" => "dk1",
            "tx2" => "dk2",
            other => other,
        };
        (key, mapped)
    }

    /// A colour the theme states itself, never a default.
    #[must_use]
    pub fn get_defined(&self, name: &str) -> Option<&str> {
        let lower = name.trim().to_ascii_lowercase();
        let (key, _) = self.slot(&lower);
        let stated = self.defined_slots.contains(key);
        self.colors.get(key).filter(|_| stated).map(String::as_str)
    }

    #[must_use]
    pub fn get(&self, name: &str) -> Option<&str> {
        let lower = name.trim().to_ascii_lowercase();
        let (key, mapped) = self.slot(&lower);
        self.colors
            .get(key)
            .or_else(|| self.colors.get(mapped))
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

pub(crate) fn parse_hex_rgb(hex: &str) -> Option<(u8, u8, u8)> {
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
                theme.defined_slots.insert(name.to_ascii_lowercase());
                theme.colors.insert(name.to_ascii_lowercase(), hex);
            }
        }
    }
    let pick_tf = |g: &str, t: &str| {
        find_tag_blocks(g, t)
            .into_iter()
            .next()
            .and_then(|b| find_attr(split_block(b).0, "typeface"))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    if let Some(maj) = find_tag_blocks(xml, "majorFont").into_iter().next() {
        let mb = split_block(maj).1;
        theme.major_font = pick_tf(mb, "latin");
        theme.major_ea = pick_tf(mb, "ea");
        theme.major_cs = pick_tf(mb, "cs");
    }
    if let Some(min) = find_tag_blocks(xml, "minorFont").into_iter().next() {
        let mb = split_block(min).1;
        theme.minor_font = pick_tf(mb, "latin");
        theme.minor_ea = pick_tf(mb, "ea");
        theme.minor_cs = pick_tf(mb, "cs");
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
    Some(PptxGradientFill {
        angle_deg,
        stops,
        ..PptxGradientFill::default()
    })
}

#[must_use]
pub fn parse_slide_background(
    part_xml: &str,
    theme: &PptxThemeColors,
) -> (Option<String>, Option<PptxGradientFill>) {
    let (bg, grad, _) =
        crate::pptx::theme_extra::parse_slide_background_rich(part_xml, theme, &HashMap::new());
    (bg, grad)
}
