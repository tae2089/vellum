//! Prefix-agnostic DOCX theme XML attribute rewriting (`#4072`).

use std::fmt::Write as _;

use crate::docx::theme::{DocxTheme, color_alias, resolve_theme_font};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::find_attr;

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
        out.push_str(rest[..pos].trim_end_matches(|c: char| c.is_ascii_whitespace()));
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

fn find_sibling_lang(xml: &str, rfonts_end: usize) -> Option<String> {
    let scope_end = xml[rfonts_end..]
        .find("rPr>")
        .map_or(xml.len().min(rfonts_end + 1024), |i| rfonts_end + i);
    let after = &xml[rfonts_end..scope_end];
    let blk = find_tag_blocks(after, "lang").into_iter().next()?;
    let a = split_block(blk).0;
    find_attr(a, "w:eastAsia")
        .or_else(|| find_attr(a, "eastAsia"))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn apply_themed_fonts(attrs: &str, theme: &DocxTheme, sibling_lang: Option<&str>) -> String {
    let mut out = attrs.to_string();
    let lang = sibling_lang
        .or_else(|| find_attr(attrs, "w:lang"))
        .or_else(|| find_attr(attrs, "lang"))
        .or(theme.default_ea_lang.as_deref());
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
        let Some(gt) = crate::xml_tag_scan::find_xml_tag_end(rest, rel + 9) else {
            break;
        };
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

/// Rewrites `themeColor`/`themeFill`/`*Theme` attributes into literal values prefix-agnostically.
#[must_use]
pub(crate) fn apply_docx_theme(xml: &str, theme: &DocxTheme) -> String {
    let named = xml.contains("theme") || xml.contains("Theme") || xml.contains("schemeClr");
    if !named || (theme.colors.is_empty() && theme.fonts.is_empty()) {
        return xml.to_string();
    }
    let literal = literal_effect_colors(xml, theme);
    let xml = literal.as_str();
    let mut out = String::with_capacity(xml.len() + 64);
    let mut cursor = 0usize;
    while let Some(rel) = xml[cursor..].find('<') {
        let start = cursor + rel;
        out.push_str(&xml[cursor..start]);
        if let Some(after) = crate::xml_tag_scan::skip_xml_non_element(xml, start) {
            out.push_str(&xml[start..after]);
            cursor = after;
            continue;
        }
        let Some(gt) = crate::xml_tag_scan::find_xml_tag_end(xml, start) else {
            out.push_str(&xml[start..]);
            return out;
        };
        let tag_raw = &xml[start + 1..gt];
        if tag_raw.starts_with('/') {
            out.push_str(&xml[start..=gt]);
            cursor = gt + 1;
            continue;
        }
        let self_close = tag_raw.trim_end().ends_with('/');
        let clean = tag_raw.trim_end().strip_suffix('/').unwrap_or(tag_raw);
        let split_at = clean
            .find(|c: char| c.is_ascii_whitespace())
            .unwrap_or(clean.len());
        let full_name = &clean[..split_at];
        let name = crate::xml_stream::local_name(full_name);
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
            "rFonts" => {
                let sib = find_sibling_lang(xml, gt + 1);
                Some(apply_themed_fonts(attrs, theme, sib.as_deref()))
            }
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
        out.push('<');
        out.push_str(full_name);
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
