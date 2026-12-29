use crate::pptx::table_types::PptxTablePalette as Palette;
use crate::pptx::theme::{PptxThemeColors, parse_hex_rgb};

#[path = "preset_ids.rs"]
mod preset_ids;

macro_rules! color {
    ($ink:expr) => {
        Some($ink.to_string())
    };
}

const ACCENTS: [&str; 7] = [
    "", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6",
];
const DEFAULT_ACCENTS: [&str; 7] = [
    "#000000", "#2563eb", "#f97316", "#10b981", "#8b5cf6", "#06b6d4", "#eab308",
];

fn preset_id(input: &str) -> Option<u128> {
    let input = input.trim().trim_start_matches('{').trim_end_matches('}');
    let mut groups = input.split('-');
    let mut id = 0_u128;
    for width in [8, 4, 4, 4, 12] {
        let group = groups.next()?;
        if group.len() != width || !group.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        id = (id << (width * 4)) | u128::from_str_radix(group, 16).ok()?;
    }
    (id > 0 && groups.next().is_none()).then_some(id)
}

pub(super) fn preset_palette(id: &str, theme: &PptxThemeColors) -> (Option<String>, Palette) {
    let Some((family, slot)) = preset_id(id).and_then(|value| {
        preset_ids::IDS
            .iter()
            .enumerate()
            .find_map(|(f, row)| row.iter().position(|&id| id == value).map(|s| (f, s)))
    }) else {
        return (None, super::styles::default_palette());
    };
    let accent = ACCENTS.get(slot).filter(|s| !s.is_empty()).and_then(|s| {
        if family == 6 {
            theme.get_defined(s)
        } else {
            theme.get(s)
        }
    });
    if family == 6
        && accent.is_none()
        && let Some(legacy) = medium_fallback(slot)
    {
        return (None, legacy);
    }
    let colors = Colors {
        dark: theme
            .get_defined("dk1")
            .and_then(|_| theme.get("tx1"))
            .unwrap_or("#000000"),
        light: theme
            .get_defined("lt1")
            .and_then(|_| theme.get("bg1"))
            .unwrap_or("#ffffff"),
        accent: accent
            .or_else(|| DEFAULT_ACCENTS.get(slot).copied())
            .unwrap_or("#000000"),
        paired: ACCENTS
            .get(slot + 1)
            .and_then(|s| {
                theme
                    .get(s)
                    .or_else(|| DEFAULT_ACCENTS.get(slot + 1).copied())
            })
            .unwrap_or("#000000"),
        colored: slot != 0,
    };
    let mut palette = Palette {
        header_fill: Some(String::new()),
        header_text: color!(colors.dark),
        band_fill: Some(String::new()),
        default_fill: Some(String::new()),
        border_color: Some(String::new()),
        body_text: color!(colors.dark),
        header_bold: Some(true),
        ..Palette::default()
    };
    match family {
        0..=4 => light_palette(family, &colors, &mut palette),
        5..=8 => medium_palette(family, &colors, &mut palette),
        _ => dark_palette(family, &colors, &mut palette),
    }
    (accent.map(str::to_string), palette)
}

struct Colors<'a> {
    dark: &'a str,
    light: &'a str,
    accent: &'a str,
    paired: &'a str,
    colored: bool,
}

fn blend(fg: &str, bg: &str, pct: u16) -> Option<String> {
    let foreground = parse_hex_rgb(fg)?;
    let background = parse_hex_rgb(bg)?;
    let mix = |a: u8, b: u8| (u16::from(a) * pct + u16::from(b) * (100 - pct) + 50) / 100;
    Some(format!(
        "#{:02x}{:02x}{:02x}",
        mix(foreground.0, background.0),
        mix(foreground.1, background.1),
        mix(foreground.2, background.2)
    ))
}

fn translucent(ink: &str, opacity: u8) -> Option<String> {
    parse_hex_rgb(ink).map_or_else(
        || color!(ink),
        |(r, g, b)| Some(format!("rgba({r}, {g}, {b}, 0.{opacity})")),
    )
}

fn light_palette(family: usize, c: &Colors<'_>, p: &mut Palette) {
    let a = if c.colored { c.accent } else { c.dark };
    match family {
        0 if c.colored => {
            p.header_fill = color!(a);
            p.band_fill = translucent(a, 4);
            p.header_text = color!(c.light);
            p.border_color = color!(a);
            p.border_mode = color!("grid");
            p.header_rule = color!(c.light);
        }
        0 => p.header_bold = Some(false),
        1 if c.colored => {
            p.table_fill = color!(a);
            p.band_fill = translucent(c.light, 2);
            p.header_text = color!(c.light);
            p.body_text = color!(c.light);
            p.border_color = blend(a, c.light, 50);
            p.border_mode = color!("outline");
            p.header_rule = color!(c.light);
            p.footer_rule = color!(c.light);
            p.column_rule = color!(c.light);
        }
        1 => {
            p.header_bold = Some(false);
            p.border_color = color!(c.dark);
            p.border_mode = color!("grid");
        }
        2 => {
            p.border_color = color!(a);
            p.border_mode = color!("horizontal-outline");
            p.header_rule = color!(a);
            p.footer_rule = color!(a);
            p.band_fill = translucent(a, 2);
        }
        3 => {
            p.header_fill = color!(a);
            p.header_text = color!(c.light);
            p.border_color = color!(a);
            p.border_mode = color!("outline");
            p.footer_rule = color!(a);
        }
        _ => {
            p.band_fill = translucent(a, 2);
            p.header_text = color!(a);
            p.border_color = color!(a);
            p.border_mode = color!("grid");
            p.header_rule = color!(a);
            p.footer_rule = color!(a);
        }
    }
}

fn medium_palette(family: usize, c: &Colors<'_>, p: &mut Palette) {
    let a = if c.colored { c.accent } else { c.dark };
    p.header_fill = color!(a);
    p.header_text = color!(c.light);
    match family {
        5 => {
            p.default_fill = color!(c.light);
            p.footer_fill = color!(c.light);
            p.band_fill = blend(a, c.light, 20);
            p.border_color = color!(a);
            p.border_mode = color!("row-grid");
            p.footer_rule = color!(a);
        }
        6 => {
            p.default_fill = blend(a, c.light, 20);
            p.band_fill = blend(a, c.light, 40);
            p.border_color = color!(c.light);
            p.border_mode = color!("grid");
        }
        7 => {
            p.default_fill = color!(c.light);
            p.footer_fill = color!(c.light);
            p.band_fill = blend(c.dark, c.light, 20);
            p.border_color = color!(c.dark);
            p.border_mode = color!("horizontal-outline");
            p.header_rule = color!(c.dark);
            p.footer_rule = color!(c.dark);
        }
        _ => {
            p.header_fill = blend(a, c.light, 20);
            p.header_text = color!(a);
            p.default_fill = p.header_fill.clone();
            p.band_fill = blend(a, c.light, 40);
            p.footer_fill = blend(c.dark, c.light, 20);
            p.border_color = color!(a);
            p.border_mode = color!("grid");
            p.footer_rule = color!(c.dark);
        }
    }
}

fn dark_palette(family: usize, c: &Colors<'_>, p: &mut Palette) {
    let a = if c.colored { c.accent } else { c.dark };
    p.border_mode = color!("none");
    p.header_text = color!(c.light);
    if family == 9 {
        let base = if c.colored { c.dark } else { c.light };
        p.header_fill = color!(c.dark);
        p.default_fill = blend(a, base, 20);
        p.band_fill = blend(a, base, 40);
        p.footer_fill = color!(a);
        p.column_fill = blend(a, base, 60);
        p.header_rule = color!(c.light);
        p.footer_rule = color!(c.light);
        p.column_rule = color!(c.light);
    } else {
        p.header_fill = color!(if c.colored { c.paired } else { c.dark });
        p.default_fill = blend(a, c.light, 20);
        p.band_fill = blend(a, c.light, 40);
        p.footer_fill = p.default_fill.clone();
        p.footer_rule = color!(c.dark);
    }
}

fn medium_fallback(slot: usize) -> Option<Palette> {
    let (header, band, body) = match slot {
        1 => ("#2563eb", "#dbeafe", "#eff6ff"),
        2 => ("#ea580c", "#ffedd5", "#fff7ed"),
        3 => ("#64748b", "#e2e8f0", "#f8fafc"),
        6 => ("#16a34a", "#dcfce7", "#f0fdf4"),
        _ => return None,
    };
    Some(Palette {
        accent: ACCENTS.get(slot).map(|s| (*s).to_string()),
        header_fill: color!(header),
        band_fill: color!(band),
        default_fill: color!(body),
        header_text: color!("#ffffff"),
        border_color: color!("#ffffff"),
        ..Palette::default()
    })
}
