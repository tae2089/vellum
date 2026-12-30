use crate::annotation::Color;
use crate::pdf_type3_redact::tokenizer::{StreamToken, tokenize_content_stream};
use crate::xml_entities::{InvalidXmlCharPolicy, decode_xml_entities};

pub(crate) use crate::xml_entities::is_valid_xml_char;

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

pub(crate) fn unescape_xml(input: &str) -> String {
    decode_xml_entities(input, InvalidXmlCharPolicy::Strip)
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
fn rgb_channel_to_u8(v: f32) -> u8 {
    v.round().clamp(0.0, 255.0) as u8
}

fn unit_float_to_u8(v: f32) -> u8 {
    rgb_channel_to_u8(v.clamp(0.0, 1.0) * 255.0)
}

fn parse_unit_float(token: &StreamToken) -> Option<f32> {
    let StreamToken::Number { raw, .. } = token else {
        return None;
    };
    raw.parse::<f32>().ok().filter(|v| v.is_finite())
}

fn parse_da_color_op(op: &str, tokens: &[StreamToken], idx: usize) -> Option<Color> {
    match op {
        "rg" if idx >= 3 => Some(Color {
            r: unit_float_to_u8(parse_unit_float(&tokens[idx - 3])?),
            g: unit_float_to_u8(parse_unit_float(&tokens[idx - 2])?),
            b: unit_float_to_u8(parse_unit_float(&tokens[idx - 1])?),
            a: 255,
        }),
        "g" if idx >= 1 => {
            let g = unit_float_to_u8(parse_unit_float(&tokens[idx - 1])?);
            Some(Color {
                r: g,
                g,
                b: g,
                a: 255,
            })
        }
        "k" if idx >= 4 => {
            let c = parse_unit_float(&tokens[idx - 4])?.clamp(0.0, 1.0);
            let m = parse_unit_float(&tokens[idx - 3])?.clamp(0.0, 1.0);
            let y = parse_unit_float(&tokens[idx - 2])?.clamp(0.0, 1.0);
            let k = parse_unit_float(&tokens[idx - 1])?.clamp(0.0, 1.0);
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
    let Some(tokens) = tokenize_content_stream(da.as_bytes()) else {
        return (None, None);
    };
    let (mut font_size, mut color) = (None, None);
    for (idx, token) in tokens.iter().enumerate() {
        let StreamToken::Op { raw: op } = token else {
            continue;
        };
        if op == "Tf"
            && idx >= 1
            && let Some(sz) = parse_unit_float(&tokens[idx - 1]).filter(|&v| v > 0.0)
        {
            font_size = Some(sz);
        } else if let Some(parsed) = parse_da_color_op(op, &tokens, idx) {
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

fn parse_css_number(number: &str) -> Option<f32> {
    if number
        .split_once('.')
        .is_some_and(|(_, fraction)| !fraction.as_bytes().first().is_some_and(u8::is_ascii_digit))
    {
        return None;
    }
    number.parse::<f32>().ok().filter(|v| v.is_finite())
}

fn parse_css_rgb_color(raw: &str) -> Option<Color> {
    let inner = raw.trim().strip_prefix("rgb(")?.strip_suffix(')')?;
    let mut parts = inner.split(',').map(str::trim);
    let (red, green, blue) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() {
        return None;
    }
    // Comma-separated rgb() requires all three channels to use the same unit kind.
    let percent = red.ends_with('%');
    let ch = |s: &str| -> Option<u8> {
        if percent {
            let value = parse_css_number(s.strip_suffix('%')?)?;
            return Some(unit_float_to_u8(value / 100.0));
        }
        let value = s.parse::<f32>().ok().filter(|n| n.is_finite())?;
        Some(rgb_channel_to_u8(value))
    };
    Some(Color {
        r: ch(red)?,
        g: ch(green)?,
        b: ch(blue)?,
        a: 255,
    })
}

fn parse_css_font_size(val: &str, allow_unitless: bool) -> Option<f32> {
    const POINTS_PER_CSS_PIXEL: f32 = 72.0 / 96.0;
    let trimmed = val.trim();
    let (number, points_per_unit) = match trimmed.split_at_checked(trimmed.len().saturating_sub(2))
    {
        Some((number, unit)) if unit.eq_ignore_ascii_case("pt") => (number, 1.0),
        Some((number, unit)) if unit.eq_ignore_ascii_case("px") => (number, POINTS_PER_CSS_PIXEL),
        // Older XFDF producers also use bare point sizes in font-size declarations.
        _ if allow_unitless => {
            let points = trimmed.parse::<f32>().ok()?;
            return (points.is_finite() && points > 0.0).then_some(points);
        }
        _ => return None,
    };
    let points = parse_css_number(number)? * points_per_unit;
    (points.is_finite() && points > 0.0).then_some(points)
}

struct CssSeparator {
    start: usize,
    end: usize,
    byte: u8,
}

/// Yields separators outside quoted strings and functions, treating comments as whitespace.
fn css_separators(css: &str) -> impl Iterator<Item = CssSeparator> + '_ {
    let bytes = css.as_bytes();
    let mut i = 0;
    let mut quote = None;
    let mut depth = 0_usize;
    std::iter::from_fn(move || {
        while let Some(&byte) = bytes.get(i) {
            let start = i;
            i += 1;
            match byte {
                b'\\' => i += 1,
                _ if quote.is_some() => {
                    if quote == Some(byte) {
                        quote = None;
                    }
                }
                b'\'' | b'"' => quote = Some(byte),
                b'/' if bytes.get(i) == Some(&b'*') => {
                    i = bytes[i + 1..]
                        .windows(2)
                        .position(|pair| pair == b"*/")
                        .map_or(bytes.len(), |end| i + 1 + end + 2);
                    if depth == 0 {
                        return Some(CssSeparator {
                            start,
                            end: i,
                            byte: b' ',
                        });
                    }
                }
                b'(' => depth += 1,
                b')' => depth = depth.saturating_sub(1),
                b' ' | b'\t' | b'\n' | b'\r' | 0x0c | b'/' | b';' if depth == 0 => {
                    return Some(CssSeparator {
                        start,
                        end: i,
                        byte,
                    });
                }
                _ => {}
            }
        }
        None
    })
}

fn css_font_shorthand_size(value: &str) -> Option<f32> {
    let mut start = 0;
    for separator in css_separators(value) {
        if let Some(size) = parse_css_font_size(&value[start..separator.start], false) {
            return Some(size);
        }
        if separator.byte == b'/' {
            return None;
        }
        start = separator.end;
    }
    parse_css_font_size(&value[start..], false)
}

/// Parses font size and text color from an XFDF `defaultstyle` CSS string.
pub(crate) fn parse_default_style(ds: &str) -> (Option<f32>, Option<Color>) {
    let (mut font_size, mut color) = (None, None);
    let ends = css_separators(ds)
        .filter_map(|separator| (separator.byte == b';').then_some(separator.start))
        .chain(std::iter::once(ds.len()));
    let mut start = 0;
    for end in ends {
        let decl = &ds[start..end];
        start = end + 1;
        let Some((k, v)) = decl.split_once(':') else {
            continue;
        };
        let (key, val) = (k.trim().to_ascii_lowercase(), v.trim());
        if key == "font-size" {
            font_size = parse_css_font_size(val, true).or(font_size);
        } else if key == "font" {
            font_size = css_font_shorthand_size(val).or(font_size);
        } else if key == "color" {
            color = parse_css_hex_color(val)
                .or_else(|| parse_css_rgb_color(&val.to_ascii_lowercase()))
                .or(color);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_style_keeps_the_last_valid_color_declaration() {
        let red = Color::from_hex_and_opacity("ff0000", 1.0);
        let blue = Color::from_hex_and_opacity("0000ff", 1.0);

        assert_eq!(parse_default_style("color:#f00;color:invalid").1, red);
        assert_eq!(
            parse_default_style("color:#f00;color:rgb(0%,0%,100%)").1,
            blue
        );
        assert_eq!(parse_default_style("color:invalid;color:#f00").1, red);
        assert_eq!(parse_default_style("color:invalid").1, None);
    }
}
