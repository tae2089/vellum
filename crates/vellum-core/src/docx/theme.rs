//! DOCX theme color and font resolver matching `docx-table/theme.ts` (#2474, #2754).

use std::collections::HashMap;
use std::fmt::Write as _;

use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::find_attr;

const SCHEME: [&str; 12] = [
    "dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6",
    "hlink", "folHlink",
];

fn color_alias(name: &str) -> &str {
    match name {
        "dark1" | "text1" | "tx1" => "dk1",
        "light1" | "background1" | "bg1" => "lt1",
        "dark2" | "text2" | "tx2" => "dk2",
        "light2" | "background2" | "bg2" => "lt2",
        "hyperlink" => "hlink",
        "followedHyperlink" => "folHlink",
        other => other,
    }
}

#[derive(Debug, Default)]
pub(crate) struct DocxTheme {
    colors: HashMap<String, String>,
    fonts: HashMap<String, String>,
    script_fonts: HashMap<(String, String), String>,
}

fn lang_to_ooxml_script(lang: &str) -> Option<&'static str> {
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

fn pick_typeface(xml: &str, tag: &str) -> Option<String> {
    let blk = find_tag_blocks(xml, tag).into_iter().next()?;
    let tf = find_attr(split_block(blk).0, "typeface")?.trim();
    (!tf.is_empty()).then(|| tf.to_string())
}

fn norm_hex6(raw: &str) -> Option<String> {
    let s = raw.trim().trim_start_matches('#');
    if s.len() != 6 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(s.to_ascii_lowercase())
}

#[must_use]
pub(crate) fn parse_docx_theme(theme_xml: &str) -> DocxTheme {
    let mut theme = DocxTheme::default();
    if let Some(scheme) = find_tag_blocks(theme_xml, "clrScheme").into_iter().next() {
        let sb = split_block(scheme).1;
        for name in SCHEME {
            let Some(entry) = find_tag_blocks(sb, name).into_iter().next() else {
                continue;
            };
            let eb = split_block(entry).1;
            let raw = find_tag_blocks(eb, "srgbClr")
                .into_iter()
                .next()
                .and_then(|b| find_attr(split_block(b).0, "val"))
                .or_else(|| {
                    find_tag_blocks(eb, "sysClr")
                        .into_iter()
                        .next()
                        .and_then(|b| find_attr(split_block(b).0, "lastClr"))
                });
            if let Some(hex) = raw.and_then(norm_hex6) {
                theme.colors.insert(name.to_string(), hex);
            }
        }
    }
    for (tag, kind) in [("majorFont", "major"), ("minorFont", "minor")] {
        let Some(blk) = find_tag_blocks(theme_xml, tag).into_iter().next() else {
            continue;
        };
        let body = split_block(blk).1;
        if let Some(latin) = pick_typeface(body, "latin") {
            theme.fonts.insert(format!("{kind}Ascii"), latin.clone());
            theme.fonts.insert(format!("{kind}HAnsi"), latin);
        }
        let mut script_ea: Option<String> = None;
        for f in find_tag_blocks(body, "font") {
            let a = split_block(f).0;
            if let (Some(script), Some(tf)) = (
                find_attr(a, "script")
                    .map(str::trim)
                    .filter(|s| !s.is_empty()),
                find_attr(a, "typeface")
                    .map(str::trim)
                    .filter(|s| !s.is_empty()),
            ) {
                theme
                    .script_fonts
                    .insert((kind.to_string(), script.to_string()), tf.to_string());
                if script == "Hang" {
                    script_ea = Some(tf.to_string());
                }
            }
        }
        let ea = pick_typeface(body, "ea").or(script_ea);
        if let Some(e) = ea {
            theme.fonts.insert(format!("{kind}EastAsia"), e);
        }
        if let Some(cs) = pick_typeface(body, "cs") {
            theme.fonts.insert(format!("{kind}Bidi"), cs);
        }
    }
    theme
}

#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn adjust_hex(hex: &str, tint: Option<&str>, shade: Option<&str>) -> String {
    let scale = |v: Option<&str>| {
        v.and_then(|s| u8::from_str_radix(s.trim(), 16).ok())
            .map_or(1.0, |b| f64::from(b) / 255.0)
    };
    let (t, s) = (scale(tint), scale(shade));
    let mut out = String::with_capacity(6);
    for i in [0usize, 2, 4] {
        let ch = f64::from(u8::from_str_radix(&hex[i..i + 2], 16).unwrap_or(0)) * s;
        let val = (ch * t + 255.0 * (1.0 - t)).round().clamp(0.0, 255.0) as u8;
        let _ = write!(out, "{val:02x}");
    }
    out
}

fn replace_attr(attrs: &str, lit_name: &str, value: &str) -> String {
    let mut out = String::with_capacity(attrs.len() + lit_name.len() + value.len() + 6);
    let mut rest = attrs;
    let needle = format!("{lit_name}=");
    while let Some(pos) = rest.find(&needle) {
        let prev_ws = pos == 0 || rest.as_bytes()[pos - 1].is_ascii_whitespace();
        if !prev_ws {
            out.push_str(&rest[..pos + needle.len()]);
            rest = &rest[pos + needle.len()..];
            continue;
        }
        let before = rest[..pos].trim_end_matches(|c: char| c.is_ascii_whitespace());
        out.push_str(before);
        let after_eq = &rest[pos + needle.len()..];
        let skip = if let Some(q) = after_eq
            .as_bytes()
            .first()
            .filter(|b| matches!(b, b'"' | b'\''))
        {
            after_eq[1..]
                .find(*q as char)
                .map_or(after_eq.len(), |i| i + 2)
        } else {
            0
        };
        rest = &after_eq[skip..];
    }
    out.push_str(rest);
    out.push(' ');
    out.push_str(lit_name);
    out.push_str("=\"");
    out.push_str(value);
    out.push('"');
    out
}

fn apply_themed_color(
    attrs: &str,
    theme: &DocxTheme,
    ref_attr: &str,
    lit_attr: &str,
    tint_attr: &str,
    shade_attr: &str,
) -> String {
    let Some(name) = find_attr(attrs, ref_attr) else {
        return attrs.to_string();
    };
    if let Some(cur) = find_attr(attrs, lit_attr)
        && !cur.is_empty()
        && !cur.eq_ignore_ascii_case("auto")
    {
        return attrs.to_string();
    }
    let Some(hex) = theme.colors.get(color_alias(name)) else {
        return attrs.to_string();
    };
    let val = adjust_hex(
        hex,
        find_attr(attrs, tint_attr),
        find_attr(attrs, shade_attr),
    );
    replace_attr(attrs, lit_attr, &val)
}

fn resolve_theme_font<'a>(theme: &'a DocxTheme, key: &str, lang: Option<&str>) -> Option<&'a str> {
    if let Some(script) = lang.and_then(lang_to_ooxml_script)
        && let Some(kind) = key.strip_suffix("EastAsia")
        && let Some(f) = theme
            .script_fonts
            .get(&(kind.to_string(), script.to_string()))
    {
        return Some(f.as_str());
    }
    theme.fonts.get(key).map(String::as_str)
}

fn apply_themed_fonts(attrs: &str, theme: &DocxTheme) -> String {
    let mut out = attrs.to_string();
    let lang = find_attr(attrs, "w:lang");
    for (ref_a, lit_a) in [
        ("w:asciiTheme", "w:ascii"),
        ("w:hAnsiTheme", "w:hAnsi"),
        ("w:eastAsiaTheme", "w:eastAsia"),
        ("w:cstheme", "w:cs"),
    ] {
        if let Some(key) = find_attr(&out, ref_a)
            && let Some(font) = resolve_theme_font(theme, key, lang)
        {
            out = replace_attr(&out, lit_a, &font.replace('"', "&quot;"));
        }
    }
    out
}

/// Rewrites `w:themeColor`/`w:themeFill`/`w:*Theme` attributes into literal values in-place.
#[must_use]
/// `w14` text effects name scheme colours the `DrawingML` way (#3452, #4054).
fn literal_effect_colors(xml: &str, theme: &DocxTheme) -> String {
    let mut out = String::with_capacity(xml.len());
    let mut rest = xml;
    while let Some(rel) = rest.find("schemeClr") {
        let Some(lt) = rest[..rel].rfind('<') else {
            out.push_str(&rest[..rel + 9]);
            rest = &rest[rel + 9..];
            continue;
        };
        let open_name = &rest[lt + 1..rel + 9];
        if !open_name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b':' | b'_' | b'-'))
            || crate::xml_stream::local_name(open_name) != "schemeClr"
        {
            out.push_str(&rest[..rel + 9]);
            rest = &rest[rel + 9..];
            continue;
        }
        let Some(gt_rel) = rest[rel + 9..].find('>') else {
            break;
        };
        let gt = rel + 9 + gt_rel;
        let tag = &rest[rel + 9..gt];
        let val_attr = find_attr(tag, "val").unwrap_or("");
        let prefix = open_name.rsplit_once(':').map_or("", |(p, _)| p);
        let close_tag = format!("</{open_name}>");
        let close = if tag.trim_end().ends_with('/') {
            Some((gt + 1, gt + 1))
        } else {
            rest[gt + 1..]
                .find(&close_tag)
                .map(|e| (gt + 1 + e, gt + 1 + e + close_tag.len()))
        };
        out.push_str(&rest[..lt]);
        let (Some(hex), Some((end, next))) = (theme.colors.get(color_alias(val_attr)), close)
        else {
            out.push_str(&rest[lt..=gt]);
            rest = &rest[gt + 1..];
            continue;
        };
        let children = &rest[gt + 1..end];
        let (srgb, attr) = if prefix.is_empty() {
            ("srgbClr".to_string(), "val".to_string())
        } else {
            (format!("{prefix}:srgbClr"), format!("{prefix}:val"))
        };
        let _ = write!(out, "<{srgb} {attr}=\"{hex}\">{children}</{srgb}>");
        rest = &rest[next..];
    }
    out.push_str(rest);
    out
}

pub(crate) fn apply_docx_theme(xml: &str, theme: &DocxTheme) -> String {
    let named = xml.contains("theme") || xml.contains("Theme") || xml.contains("schemeClr");
    if !named || (theme.colors.is_empty() && theme.fonts.is_empty()) {
        return xml.to_string();
    }
    let literal = literal_effect_colors(xml, theme);
    let xml = literal.as_str();
    let mut out = String::with_capacity(xml.len() + 64);
    let mut cursor = 0usize;
    while let Some(rel) = xml[cursor..].find("<w:") {
        let start = cursor + rel;
        out.push_str(&xml[cursor..start]);
        let Some(gt_rel) = xml[start..].find('>') else {
            out.push_str(&xml[start..]);
            return out;
        };
        let gt = start + gt_rel;
        let tag_raw = &xml[start + 3..gt];
        let self_close = tag_raw.ends_with('/');
        let clean = tag_raw.strip_suffix('/').unwrap_or(tag_raw);
        let split_at = clean
            .find(|c: char| c.is_ascii_whitespace())
            .unwrap_or(clean.len());
        let name = &clean[..split_at];
        let attrs = &clean[split_at..];
        let rewritten = match name {
            "color" => Some(apply_themed_color(
                attrs,
                theme,
                "w:themeColor",
                "w:val",
                "w:themeTint",
                "w:themeShade",
            )),
            "shd" => Some(apply_themed_color(
                attrs,
                theme,
                "w:themeFill",
                "w:fill",
                "w:themeFillTint",
                "w:themeFillShade",
            )),
            "rFonts" => Some(apply_themed_fonts(attrs, theme)),
            "top" | "left" | "bottom" | "right" | "start" | "end" | "insideH" | "insideV"
            | "between" | "bar" | "bdr" | "tl2br" | "tr2bl" | "u" => Some(apply_themed_color(
                attrs,
                theme,
                "w:themeColor",
                "w:color",
                "w:themeTint",
                "w:themeShade",
            )),
            _ => None,
        };
        out.push_str("<w:");
        out.push_str(name);
        if let Some(a) = rewritten {
            out.push_str(&a);
        } else {
            out.push_str(attrs);
        }
        if self_close {
            out.push('/');
        }
        out.push('>');
        cursor = gt + 1;
    }
    out.push_str(&xml[cursor..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_docx_theme_east_asia_font_by_lang() {
        let theme_xml = r#"<a:theme><a:themeElements><a:fontScheme>
          <a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/>
            <a:font script="Jpan" typeface="MS Mincho"/>
            <a:font script="Hang" typeface="Malgun Gothic"/>
          </a:minorFont></a:fontScheme></a:themeElements></a:theme>"#;
        let theme = parse_docx_theme(theme_xml);
        let out_ja = apply_docx_theme(
            r#"<w:rFonts w:eastAsiaTheme="minorEastAsia" w:lang="ja-JP"/>"#,
            &theme,
        );
        assert!(out_ja.contains(r#"w:eastAsia="MS Mincho""#));
        let out_def = apply_docx_theme(r#"<w:rFonts w:eastAsiaTheme="minorEastAsia"/>"#, &theme);
        assert!(out_def.contains(r#"w:eastAsia="Malgun Gothic""#));
    }
}
