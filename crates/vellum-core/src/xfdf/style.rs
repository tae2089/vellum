use crate::annotation::Color;

/// Returns true for characters allowed in XML 1.0 documents.
pub(crate) fn is_valid_xml_char(ch: char) -> bool {
    matches!(
        ch,
        '\u{0009}'
            | '\u{000A}'
            | '\u{000D}'
            | '\u{0020}'..='\u{D7FF}'
            | '\u{E000}'..='\u{FFFD}'
            | '\u{10000}'..='\u{10FFFF}'
    )
}

/// Removes characters illegal in XML 1.0 (including NUL and C0 control chars except HT/LF/CR).
pub(crate) fn sanitize_xml_text(input: &str) -> String {
    if input.chars().all(is_valid_xml_char) {
        return input.to_string();
    }
    input.chars().filter(|&ch| is_valid_xml_char(ch)).collect()
}

pub(crate) fn escape_xml(input: &str) -> String {
    sanitize_xml_text(input)
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn decode_numeric_entity(tail: &str) -> Option<(char, &str)> {
    let body = tail.strip_prefix("&#")?;
    let semi = body.find(';')?;
    if semi == 0 || semi > 10 {
        return None;
    }
    let digits = &body[..semi];
    let code = if let Some(hex) = digits
        .strip_prefix('x')
        .or_else(|| digits.strip_prefix('X'))
    {
        u32::from_str_radix(hex, 16).ok()?
    } else {
        digits.parse::<u32>().ok()?
    };
    Some((char::from_u32(code)?, &body[semi + 1..]))
}

pub(crate) fn unescape_xml(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let tail = &rest[amp..];
        if let Some(after) = tail.strip_prefix("&amp;") {
            out.push('&');
            rest = after;
        } else if let Some(after) = tail.strip_prefix("&lt;") {
            out.push('<');
            rest = after;
        } else if let Some(after) = tail.strip_prefix("&gt;") {
            out.push('>');
            rest = after;
        } else if let Some(after) = tail.strip_prefix("&quot;") {
            out.push('"');
            rest = after;
        } else if let Some(after) = tail.strip_prefix("&apos;") {
            out.push('\'');
            rest = after;
        } else if let Some((ch, after)) = decode_numeric_entity(tail) {
            if is_valid_xml_char(ch) {
                out.push(ch);
            }
            rest = after;
        } else {
            out.push('&');
            rest = &tail[1..];
        }
    }
    out.push_str(rest);
    out
}

/// Normalizes an XFDF `<line>` `head`/`tail` ending name; absent or `"None"` maps to `"None"`.
pub(crate) fn normalize_line_ending(raw: Option<&str>) -> String {
    match raw.map(str::trim) {
        None | Some("") => "None".to_string(),
        Some(v) if v.eq_ignore_ascii_case("none") => "None".to_string(),
        Some(v) => v.to_string(),
    }
}

#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn unit_float_to_u8(v: f32) -> u8 {
    (v.clamp(0.0, 1.0) * 255.0).round().clamp(0.0, 255.0) as u8
}

fn parse_unit_float(token: &str) -> Option<f32> {
    token.parse::<f32>().ok().filter(|v| v.is_finite())
}

fn parse_da_color_op(op: &str, tokens: &[&str], idx: usize) -> Option<Color> {
    match op {
        "rg" if idx >= 3 => Some(Color {
            r: unit_float_to_u8(parse_unit_float(tokens[idx - 3])?),
            g: unit_float_to_u8(parse_unit_float(tokens[idx - 2])?),
            b: unit_float_to_u8(parse_unit_float(tokens[idx - 1])?),
            a: 255,
        }),
        "g" if idx >= 1 => {
            let g = unit_float_to_u8(parse_unit_float(tokens[idx - 1])?);
            Some(Color {
                r: g,
                g,
                b: g,
                a: 255,
            })
        }
        "k" if idx >= 4 => {
            let c = parse_unit_float(tokens[idx - 4])?.clamp(0.0, 1.0);
            let m = parse_unit_float(tokens[idx - 3])?.clamp(0.0, 1.0);
            let y = parse_unit_float(tokens[idx - 2])?.clamp(0.0, 1.0);
            let k = parse_unit_float(tokens[idx - 1])?.clamp(0.0, 1.0);
            Some(Color {
                r: unit_float_to_u8((1.0 - c) * (1.0 - k)),
                g: unit_float_to_u8((1.0 - m) * (1.0 - k)),
                b: unit_float_to_u8((1.0 - y) * (1.0 - k)),
                a: 255,
            })
        }
        _ => None,
    }
}

/// Parses font size (`Tf`) and text color (`rg`/`g`/`k`) from a PDF `defaultappearance` string.
pub(crate) fn parse_default_appearance(da: &str) -> (Option<f32>, Option<Color>) {
    let tokens: Vec<&str> = da.split_whitespace().collect();
    let (mut font_size, mut color) = (None, None);
    for (idx, &tok) in tokens.iter().enumerate() {
        if tok == "Tf"
            && idx >= 1
            && let Some(sz) = parse_unit_float(tokens[idx - 1]).filter(|&v| v > 0.0)
        {
            font_size = Some(sz);
        } else if let Some(parsed) = parse_da_color_op(tok, &tokens, idx) {
            color = Some(parsed);
        }
    }
    (font_size, color)
}

fn parse_css_hex_color(raw: &str) -> Option<Color> {
    let hex = raw.trim().strip_prefix('#')?;
    if !hex.is_ascii() {
        return None;
    }
    if hex.len() == 6 {
        return Color::from_hex_and_opacity(hex, 1.0);
    }
    if hex.len() == 3 {
        let expanded: String = hex.chars().flat_map(|c| [c, c]).collect();
        return Color::from_hex_and_opacity(&expanded, 1.0);
    }
    None
}

fn parse_css_rgb_color(raw: &str) -> Option<Color> {
    let inner = raw.trim().strip_prefix("rgb(")?.strip_suffix(')')?;
    let parts: Vec<&str> = inner.split(',').map(str::trim).collect();
    if parts.len() != 3 {
        return None;
    }
    let ch = |s: &str| -> Option<u8> {
        let v = s.parse::<f32>().ok().filter(|n| n.is_finite())?;
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        Some(v.round().clamp(0.0, 255.0) as u8)
    };
    Some(Color {
        r: ch(parts[0])?,
        g: ch(parts[1])?,
        b: ch(parts[2])?,
        a: 255,
    })
}

fn parse_css_font_size(val: &str) -> Option<f32> {
    let trimmed = val.trim();
    let num_str = trimmed
        .strip_suffix("pt")
        .or_else(|| trimmed.strip_suffix("PT"))
        .or_else(|| trimmed.strip_suffix("px"))
        .or_else(|| trimmed.strip_suffix("PX"))
        .unwrap_or(trimmed)
        .trim();
    num_str
        .parse::<f32>()
        .ok()
        .filter(|&v| v.is_finite() && v > 0.0)
}

/// Parses font size and text color from an XFDF `defaultstyle` CSS string.
pub(crate) fn parse_default_style(ds: &str) -> (Option<f32>, Option<Color>) {
    let (mut font_size, mut color) = (None, None);
    for decl in ds.split(';') {
        let Some((k, v)) = decl.split_once(':') else {
            continue;
        };
        let (key, val) = (k.trim().to_ascii_lowercase(), v.trim());
        if key == "font-size" {
            font_size = parse_css_font_size(val).or(font_size);
        } else if key == "font" {
            for tok in val.split_whitespace() {
                let low = tok.to_ascii_lowercase();
                if low.ends_with("pt") {
                    font_size = parse_css_font_size(&low).or(font_size);
                }
            }
        } else if key == "color" {
            color =
                parse_css_hex_color(val).or_else(|| parse_css_rgb_color(&val.to_ascii_lowercase()));
        }
    }
    (font_size, color)
}

/// Formats a PDF `defaultappearance` string for FreeText export.
pub(crate) fn format_default_appearance(color: Color, font_size: f32) -> String {
    format!(
        "{:.4} {:.4} {:.4} rg /Helv {font_size:.2} Tf",
        f32::from(color.r) / 255.0,
        f32::from(color.g) / 255.0,
        f32::from(color.b) / 255.0
    )
}

/// Formats an XFDF `defaultstyle` CSS string for FreeText export.
pub(crate) fn format_default_style(color: Color, font_size: f32) -> String {
    format!(
        "font: Helvetica,sans-serif {font_size:.2}pt; color:{}",
        color.to_hex_rgb()
    )
}
