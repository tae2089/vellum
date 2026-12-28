//! Theme, indexed, ARGB, tint, pattern, and numFmt bracket color resolution (#3872).

use crate::xml_stream::{XmlStreamTokenizer, XmlToken, find_attr, local_name};

pub const DEFAULT_THEME_SLOTS: [&str; 12] = [
    "#ffffff", "#000000", "#e7e6e6", "#44546a", "#4472c4", "#ed7d31", "#a5a5a5", "#ffc000",
    "#5b9bd5", "#70ad47", "#0563c1", "#954f72",
];

pub const STANDARD_INDEXED_COLORS: [&str; 66] = [
    "#000000", "#ffffff", "#ff0000", "#00ff00", "#0000ff", "#ffff00", "#ff00ff", "#00ffff",
    "#000000", "#ffffff", "#ff0000", "#00ff00", "#0000ff", "#ffff00", "#ff00ff", "#00ffff",
    "#800000", "#008000", "#000080", "#808000", "#800080", "#008080", "#c0c0c0", "#808080",
    "#9999ff", "#993366", "#ffffcc", "#ccffff", "#660066", "#ff8080", "#0066cc", "#ccccff",
    "#000080", "#ff00ff", "#ffff00", "#00ffff", "#800080", "#800000", "#008080", "#0000ff",
    "#00ccff", "#ccffff", "#ccffcc", "#ffff99", "#99ccff", "#ff99cc", "#cc99ff", "#ffcc99",
    "#3366ff", "#33cccc", "#99cc00", "#ffcc00", "#ff9900", "#ff6600", "#666699", "#969696",
    "#003366", "#339966", "#003300", "#333300", "#993300", "#993366", "#333399", "#333333",
    "#000000", "#ffffff",
];

#[must_use]
pub fn default_theme_slots() -> Vec<String> {
    DEFAULT_THEME_SLOTS
        .iter()
        .map(|s| (*s).to_string())
        .collect()
}

#[must_use]
pub fn default_indexed_colors() -> Vec<String> {
    STANDARD_INDEXED_COLORS
        .iter()
        .map(|s| (*s).to_string())
        .collect()
}

#[must_use]
pub fn normalize_argb(raw: Option<&str>) -> Option<String> {
    let clean = raw?.trim().trim_start_matches('#');
    let rgb = if clean.len() == 8 { &clean[2..] } else { clean };
    if rgb.len() == 6 && rgb.bytes().all(|b| b.is_ascii_hexdigit()) {
        Some(format!("#{}", rgb.to_ascii_lowercase()))
    } else {
        None
    }
}

#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn clamp_u8(v: f64) -> u8 {
    v.round().clamp(0.0, 255.0) as u8
}

#[must_use]
pub fn apply_tint(hex: &str, tint: f64) -> String {
    if !tint.is_finite() || tint == 0.0 || hex.len() != 7 {
        return hex.to_string();
    }
    let parse_byte =
        |range: std::ops::Range<usize>| f64::from(u8::from_str_radix(&hex[range], 16).unwrap_or(0));
    let adj = |c: f64| -> u8 {
        let v = if tint < 0.0 {
            c * (1.0 + tint)
        } else {
            c + (255.0 - c) * tint
        };
        clamp_u8(v)
    };
    format!(
        "#{:02x}{:02x}{:02x}",
        adj(parse_byte(1..3)),
        adj(parse_byte(3..5)),
        adj(parse_byte(5..7))
    )
}

#[must_use]
pub fn blend_hex_colors(fg: &str, bg: &str, fg_weight: f64) -> String {
    if fg.len() != 7 || bg.len() != 7 {
        return fg.to_string();
    }
    let w = fg_weight.clamp(0.0, 1.0);
    let byte =
        |s: &str, r: std::ops::Range<usize>| f64::from(u8::from_str_radix(&s[r], 16).unwrap_or(0));
    let mix = |a: f64, b: f64| -> u8 { clamp_u8(a * w + b * (1.0 - w)) };
    format!(
        "#{:02x}{:02x}{:02x}",
        mix(byte(fg, 1..3), byte(bg, 1..3)),
        mix(byte(fg, 3..5), byte(bg, 3..5)),
        mix(byte(fg, 5..7), byte(bg, 5..7)),
    )
}

#[must_use]
pub fn resolve_pattern_fill_color(
    pat_type: &str,
    fg: Option<&str>,
    bg: Option<&str>,
) -> Option<String> {
    if pat_type == "none" {
        return None;
    }
    if pat_type.is_empty() || pat_type == "solid" {
        return fg.map(str::to_string).or_else(|| {
            (pat_type == "solid")
                .then(|| bg.map(str::to_string))
                .flatten()
        });
    }
    if fg.is_none() && bg.is_none() {
        return None;
    }
    let weight = match pat_type {
        "darkgray" => 0.75,
        "mediumgray" | "darkgrid" => 0.5,
        "darkhorizontal" | "darkvertical" | "darkdown" | "darkup" | "darktrellis" => 0.45,
        "lightgray" => 0.25,
        "lighthorizontal" | "lightvertical" | "lightdown" | "lightup" | "lightgrid"
        | "lighttrellis" => 0.22,
        "gray125" => 0.125,
        "gray0625" => 0.0625,
        _ => 0.35,
    };
    Some(blend_hex_colors(
        fg.unwrap_or("#000000"),
        bg.unwrap_or("#ffffff"),
        weight,
    ))
}

#[must_use]
pub fn resolve_color_attrs(
    attrs: &str,
    theme_slots: &[String],
    indexed_colors: &[String],
) -> Option<String> {
    if let Some(rgb) = normalize_argb(find_attr(attrs, "rgb")) {
        return Some(rgb);
    }
    if let Some(theme_raw) = find_attr(attrs, "theme")
        && let Ok(idx) = theme_raw.trim().parse::<usize>()
        && let Some(base) = theme_slots.get(idx)
    {
        if let Some(tint_raw) = find_attr(attrs, "tint")
            && let Ok(tint) = tint_raw.trim().parse::<f64>()
        {
            return Some(apply_tint(base, tint));
        }
        return Some(base.clone());
    }
    if let Some(idx_raw) = find_attr(attrs, "indexed")
        && let Ok(idx) = idx_raw.trim().parse::<usize>()
    {
        return indexed_colors.get(idx).cloned();
    }
    None
}

#[must_use]
pub fn parse_theme_slots(theme_xml: Option<&str>) -> Vec<String> {
    let mut slots = default_theme_slots();
    let Some(xml) = theme_xml else {
        return slots;
    };
    let Ok(mut tok) = XmlStreamTokenizer::new(xml) else {
        return slots;
    };
    let mut in_scheme = false;
    let mut active_slot: Option<usize> = None;
    while let Ok(Some(token)) = tok.next_token() {
        match token {
            XmlToken::StartElement {
                name,
                attrs_raw: attrs,
                self_closing,
            } => {
                let ln = local_name(name);
                if ln == "clrScheme" {
                    in_scheme = !self_closing;
                } else if in_scheme {
                    if let Some(idx) = theme_slot_index(ln) {
                        active_slot = if self_closing { None } else { Some(idx) };
                    } else if let Some(idx) = active_slot {
                        let hex = if ln == "srgbClr" {
                            normalize_argb(find_attr(attrs, "val"))
                        } else if ln == "sysClr" {
                            normalize_argb(find_attr(attrs, "lastClr"))
                        } else {
                            None
                        };
                        if let Some(color) = hex {
                            slots[idx] = color;
                        }
                    }
                }
            }
            XmlToken::EndElement { name } => {
                let ln = local_name(name);
                if ln == "clrScheme" {
                    break;
                }
                if theme_slot_index(ln).is_some() {
                    active_slot = None;
                }
            }
            _ => {}
        }
    }
    slots
}

fn theme_slot_index(name: &str) -> Option<usize> {
    match name {
        "lt1" => Some(0),
        "dk1" => Some(1),
        "lt2" => Some(2),
        "dk2" => Some(3),
        "accent1" => Some(4),
        "accent2" => Some(5),
        "accent3" => Some(6),
        "accent4" => Some(7),
        "accent5" => Some(8),
        "accent6" => Some(9),
        "hlink" => Some(10),
        "folHlink" => Some(11),
        _ => None,
    }
}

#[must_use]
pub fn extract_numfmt_color(section: &str, indexed_colors: &[String]) -> Option<String> {
    let bytes = section.as_bytes();
    let mut i = 0usize;
    let mut in_quotes = false;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' {
            in_quotes = !in_quotes;
            i += 1;
            continue;
        }
        if !in_quotes && b == b'\\' {
            i = (i + 2).min(bytes.len());
            continue;
        }
        if !in_quotes
            && b == b'['
            && let Some(rel_end) = section[i + 1..].find(']')
        {
            let inner = section[i + 1..i + 1 + rel_end].trim().to_ascii_lowercase();
            if let Some(color) = resolve_bracket_color(&inner, indexed_colors) {
                return Some(color);
            }
            i = i + 2 + rel_end;
            continue;
        }
        i += 1;
    }
    None
}

fn resolve_bracket_color(inner: &str, indexed_colors: &[String]) -> Option<String> {
    let named = match inner {
        "black" => Some("#000000"),
        "white" => Some("#ffffff"),
        "red" => Some("#ff0000"),
        "green" => Some("#008000"),
        "blue" => Some("#0000ff"),
        "yellow" => Some("#ffff00"),
        "magenta" => Some("#ff00ff"),
        "cyan" => Some("#00ffff"),
        _ => None,
    };
    if let Some(hex) = named {
        return Some(hex.to_string());
    }
    if let Some(rest) = inner.strip_prefix("color")
        && let Ok(n) = rest.parse::<usize>()
        && (1..=56).contains(&n)
    {
        return indexed_colors.get(n + 7).cloned();
    }
    None
}
