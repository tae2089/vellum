//! `DrawingML` colors: every color kind and its ordered modifiers (#1456, #1572, #1668).

#![allow(clippy::many_single_char_names)]

use crate::pptx::text::xml::children;
use crate::pptx::theme::{PptxThemeColors, split_block};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::find_attr;

/// Red, green, blue and alpha as fractions.
type Rgba = [f64; 4];

/// `name rrggbb`; `dk`, `lt`, `med` and `grey` spellings are read as these.
const PRESETS: &str = "aliceblue f0f8ff;antiquewhite faebd7;aqua 00ffff;aquamarine 7fffd4;azure f0ffff;beige f5f5dc;bisque ffe4c4;black 000000;blanchedalmond ffebcd;blue 0000ff;blueviolet 8a2be2;brown a52a2a;burlywood deb887;cadetblue 5f9ea0;chartreuse 7fff00;chocolate d2691e;coral ff7f50;cornflowerblue 6495ed;cornsilk fff8dc;crimson dc143c;cyan 00ffff;darkblue 00008b;darkcyan 008b8b;darkgoldenrod b8860b;darkgray a9a9a9;darkgreen 006400;darkkhaki bdb76b;darkmagenta 8b008b;darkolivegreen 556b2f;darkorange ff8c00;darkorchid 9932cc;darkred 8b0000;darksalmon e9967a;darkseagreen 8fbc8f;darkslateblue 483d8b;darkslategray 2f4f4f;darkturquoise 00ced1;darkviolet 9400d3;deeppink ff1493;deepskyblue 00bfff;dimgray 696969;dodgerblue 1e90ff;firebrick b22222;floralwhite fffaf0;forestgreen 228b22;fuchsia ff00ff;gainsboro dcdcdc;ghostwhite f8f8ff;gold ffd700;goldenrod daa520;gray 808080;green 008000;greenyellow adff2f;honeydew f0fff0;hotpink ff69b4;indianred cd5c5c;indigo 4b0082;ivory fffff0;khaki f0e68c;lavender e6e6fa;lavenderblush fff0f5;lawngreen 7cfc00;lemonchiffon fffacd;lightblue add8e6;lightcoral f08080;lightcyan e0ffff;lightgoldenrodyellow fafad2;lightgray d3d3d3;lightgreen 90ee90;lightpink ffb6c1;lightsalmon ffa07a;lightseagreen 20b2aa;lightskyblue 87cefa;lightslategray 778899;lightsteelblue b0c4de;lightyellow ffffe0;lime 00ff00;limegreen 32cd32;linen faf0e6;magenta ff00ff;maroon 800000;mediumaquamarine 66cdaa;mediumblue 0000cd;mediumorchid ba55d3;mediumpurple 9370db;mediumseagreen 3cb371;mediumslateblue 7b68ee;mediumspringgreen 00fa9a;mediumturquoise 48d1cc;mediumvioletred c71585;midnightblue 191970;mintcream f5fffa;mistyrose ffe4e1;moccasin ffe4b5;navajowhite ffdead;navy 000080;oldlace fdf5e6;olive 808000;olivedrab 6b8e23;orange ffa500;orangered ff4500;orchid da70d6;palegoldenrod eee8aa;palegreen 98fb98;paleturquoise afeeee;palevioletred db7093;papayawhip ffefd5;peachpuff ffdab9;peru cd853f;pink ffc0cb;plum dda0dd;powderblue b0e0e6;purple 800080;red ff0000;rosybrown bc8f8f;royalblue 4169e1;saddlebrown 8b4513;salmon fa8072;sandybrown f4a460;seagreen 2e8b57;seashell fff5ee;sienna a0522d;silver c0c0c0;skyblue 87ceeb;slateblue 6a5acd;slategray 708090;snow fffafa;springgreen 00ff7f;steelblue 4682b4;tan d2b48c;teal 008080;thistle d8bfd8;tomato ff6347;turquoise 40e0d0;violet ee82ee;wheat f5deb3;white ffffff;whitesmoke f5f5f5;yellow ffff00;yellowgreen 9acd32";

/// The fixed Windows palette for `a:sysClr` without `lastClr`.
const SYSTEM: &str = "scrollbar c8c8c8;background 000000;activeCaption 99b4d1;inactiveCaption bfcddb;menu f0f0f0;window ffffff;windowFrame 646464;menuText 000000;windowText 000000;captionText 000000;activeBorder b4b4b4;inactiveBorder f4f7fc;appWorkspace ababab;highlight 0078d7;highlightText ffffff;btnFace f0f0f0;btnShadow a0a0a0;grayText 6d6d6d;btnText 000000;inactiveCaptionText 434e54;btnHighlight ffffff;3dDkShadow 696969;3dLight e3e3e3;infoText 000000;infoBk ffffe1;hotLight 0066cc;gradientActiveCaption b9d1ea;gradientInactiveCaption d7e4f2;menuHighlight 3399ff;menuBar f0f0f0";

fn lookup(table: &str, name: &str) -> Option<Rgba> {
    table.split(';').find_map(|entry| {
        let (key, hex) = entry.split_once(' ')?;
        (key == name).then(|| hex_rgba(hex)).flatten()
    })
}

fn preset(name: &str) -> Option<Rgba> {
    let lower = name.trim().to_ascii_lowercase().replace("grey", "gray");
    let full = [("dk", "dark"), ("lt", "light"), ("med", "medium")]
        .iter()
        .find_map(|(short, long)| {
            let rest = lower.strip_prefix(short)?;
            (!lower.starts_with(long)).then(|| format!("{long}{rest}"))
        });
    lookup(PRESETS, full.as_deref().unwrap_or(&lower))
}

fn hex_rgba(hex: &str) -> Option<Rgba> {
    let h = hex.trim().trim_start_matches('#');
    if h.len() != 6 || !h.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let value = u32::from_str_radix(h, 16).ok()?;
    let [_, r, g, b] = value.to_be_bytes();
    Some([r, g, b, 255].map(|v| f64::from(v) / 255.0))
}

/// A `#rrggbb` or `rgba(...)` color as written by `write`.
fn read(color: &str) -> Rgba {
    let parts = color
        .strip_prefix("rgba(")
        .and_then(|rest| rest.strip_suffix(')'))
        .map(|rest| rest.split(',').map(str::trim).collect::<Vec<_>>());
    match parts.as_deref() {
        Some([r, g, b, a]) => {
            let channel = |v: &str| v.parse::<f64>().unwrap_or(128.0) / 255.0;
            [channel(r), channel(g), channel(b), a.parse().unwrap_or(1.0)]
        }
        _ => hex_rgba(color).unwrap_or([0.5, 0.5, 0.5, 1.0]),
    }
}

#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn write(color: Rgba) -> String {
    let [r, g, b] =
        [color[0], color[1], color[2]].map(|v| (v.clamp(0.0, 1.0) * 255.0).round() as u8);
    if color[3] < 1.0 - 1e-4 {
        let alpha = (color[3].clamp(0.0, 1.0) * 10_000.0).round() / 10_000.0;
        format!("rgba({r}, {g}, {b}, {alpha})")
    } else {
        format!("#{r:02x}{g:02x}{b:02x}")
    }
}

/// Foreground over background by the share a pattern's ink covers.
pub(crate) fn blend(front: &str, back: &str, share: f64) -> String {
    let (f, b) = (read(front), read(back));
    let t = share.clamp(0.0, 1.0);
    // Mixed in bytes, as the channels are written.
    let mut out: Rgba = std::array::from_fn(|i| {
        (((f[i] * 255.0).round() * t + (b[i] * 255.0).round() * (1.0 - t)).round()) / 255.0
    });
    out[3] = f[3] * t + b[3] * (1.0 - t);
    write(out)
}

/// Thousandths of a percent, or a literal percentage.
pub(crate) fn percent(raw: Option<&str>) -> Option<f64> {
    let token = raw?.trim();
    let (digits, scale) = token
        .strip_suffix('%')
        .map_or((token, 100_000.0), |d| (d, 100.0));
    digits
        .parse::<f64>()
        .ok()
        .filter(|v| v.is_finite())
        .map(|v| v / scale)
}

fn to_hsl([r, g, b, _]: Rgba) -> (f64, f64, f64) {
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
        (g - b) / d + if g < b { 6.0 } else { 0.0 }
    } else if (max - g).abs() < f64::EPSILON {
        (b - r) / d + 2.0
    } else {
        (r - g) / d + 4.0
    };
    (h / 6.0, s, l)
}

fn from_hsl(h: f64, s: f64, l: f64, alpha: f64) -> Rgba {
    if s == 0.0 {
        return [l, l, l, alpha];
    }
    let q = if l < 0.5 {
        l * (1.0 + s)
    } else {
        l + s - l * s
    };
    let p = 2.0 * l - q;
    let channel = |t: f64| {
        let t = t.rem_euclid(1.0);
        if t < 1.0 / 6.0 {
            p + (q - p) * 6.0 * t
        } else if t < 0.5 {
            q
        } else if t < 2.0 / 3.0 {
            p + (q - p) * (2.0 / 3.0 - t) * 6.0
        } else {
            p
        }
    };
    [
        channel(h + 1.0 / 3.0),
        channel(h),
        channel(h - 1.0 / 3.0),
        alpha,
    ]
}

fn to_linear(v: f64) -> f64 {
    if v <= 0.040_45 {
        v / 12.92
    } else {
        ((v + 0.055) / 1.055).powf(2.4)
    }
}

fn to_srgb(v: f64) -> f64 {
    if v <= 0.003_130_8 {
        v * 12.92
    } else {
        1.055 * v.powf(1.0 / 2.4) - 0.055
    }
}

fn transform(color: Rgba, name: &str, value: &str) -> Rgba {
    let [r, g, b, a] = color;
    if name == "gray" {
        let gray = 0.22 * r + 0.72 * g + 0.06 * b;
        return [gray, gray, gray, a];
    }
    let (h, s, l) = to_hsl(color);
    if name == "comp" {
        return from_hsl((h + 0.5).rem_euclid(1.0), s, l, a);
    }
    // Hue offsets use 60,000 units per degree.
    let amount = if name == "hueOff" {
        value.parse::<f64>().ok().map(|v| v / 21_600_000.0)
    } else {
        percent(Some(value))
    };
    let Some(x) = amount else {
        return color;
    };
    let linear = |offset: f64| {
        let [r, g, b] = [r, g, b].map(|v| to_srgb(to_linear(v) * x + offset));
        [r, g, b, a]
    };
    let unit = |v: f64| v.clamp(0.0, 1.0);
    match name {
        "alpha" => [r, g, b, x],
        "shade" => linear(0.0),
        "tint" => linear(1.0 - x),
        "satMod" => from_hsl(h, unit(s * x), l, a),
        "satOff" => from_hsl(h, unit(s + x), l, a),
        "lumMod" => from_hsl(h, s, unit(l * x), a),
        "lumOff" => from_hsl(h, s, unit(l + x), a),
        "hueOff" => from_hsl((h + x).rem_euclid(1.0), s, l, a),
        "hueMod" => from_hsl((h * x).rem_euclid(1.0), s, l, a),
        _ => color,
    }
}

/// The modifiers of a color element apply in the order they are written.
fn modified(mut color: Rgba, element: &str) -> String {
    for (name, node) in children(split_block(element).1) {
        let value = find_attr(split_block(node).0, "val").unwrap_or("");
        color = transform(color, name, value);
    }
    write(color)
}

fn base_of(kind: &str, attrs: &str, theme: &PptxThemeColors) -> Option<Rgba> {
    let attr = |name| find_attr(attrs, name);
    match kind {
        "srgbClr" => attr("val").and_then(hex_rgba),
        "schemeClr" => theme.get(attr("val")?).map(read),
        "sysClr" => attr("lastClr")
            .and_then(hex_rgba)
            .or_else(|| lookup(SYSTEM, attr("val")?)),
        "prstClr" => attr("val").and_then(preset),
        "hslClr" => {
            let hue = attr("hue")?.parse::<f64>().ok()?;
            let sat = percent(attr("sat"))?.clamp(0.0, 1.0);
            let lum = percent(attr("lum"))?.clamp(0.0, 1.0);
            Some(from_hsl(
                (hue / 60_000.0).rem_euclid(360.0) / 360.0,
                sat,
                lum,
                1.0,
            ))
        }
        "scrgbClr" => {
            let [r, g, b] = ["r", "g", "b"].map(|c| percent(attr(c)).map(to_srgb));
            Some([r?, g?, b?, 1.0])
        }
        _ => None,
    }
}

/// The color of the first color element in `xml`, as `#rrggbb` or `rgba(...)`.
#[must_use]
pub fn resolve_drawing_color(xml: &str, theme: &PptxThemeColors) -> Option<String> {
    [
        "srgbClr",
        "schemeClr",
        "sysClr",
        "prstClr",
        "hslClr",
        "scrgbClr",
    ]
    .iter()
    .find_map(|kind| {
        if !xml.contains(kind) {
            return None;
        }
        let element = find_tag_blocks(xml, kind).into_iter().next()?;
        let color = base_of(kind, split_block(element).0, theme)?;
        Some(modified(color, element))
    })
}
