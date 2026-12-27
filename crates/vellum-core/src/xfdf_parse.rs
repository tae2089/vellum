use std::fmt::Write;

use crate::annotation::{AnnotationStatus, Point, Rect};
use crate::xfdf::date_text::{
    parse_strict_iso_date, parse_strict_pdf_date, strip_markup_to_plain_text,
};
use crate::xfdf::{XfdfError, unescape_xml};

pub(crate) fn is_supported_xfdf_tag(tag: &str) -> bool {
    matches!(
        tag,
        "highlight"
            | "underline"
            | "strikeout"
            | "square"
            | "line"
            | "polyline"
            | "polygon"
            | "ink"
            | "freetext"
            | "text"
            | "redact"
            | "watermark"
            | "stamp"
    )
}

pub(crate) fn find_tag_end(raw: &str) -> Option<usize> {
    let mut quote: Option<char> = None;
    for (idx, ch) in raw.char_indices() {
        match quote {
            Some(q) if ch == q => quote = None,
            None if ch == '"' || ch == '\'' => quote = Some(ch),
            None if ch == '>' => return Some(idx),
            Some(_) | None => {}
        }
    }
    None
}

pub(crate) fn parse_attrs(raw: &str) -> Result<Vec<(String, String)>, XfdfError> {
    let mut attrs = Vec::new();
    let mut rest = raw.trim();
    while !rest.is_empty() {
        let eq = rest
            .find('=')
            .ok_or_else(|| XfdfError::Parse(format!("expected '=' in attributes: {rest}")))?;
        let name = rest[..eq].trim().to_string();
        let after_eq = rest[eq + 1..].trim_start();
        let quote = after_eq
            .chars()
            .next()
            .filter(|c| *c == '"' || *c == '\'')
            .ok_or_else(|| XfdfError::Parse(format!("expected quoted value for '{name}'")))?;
        let value_start = &after_eq[1..];
        let end = value_start
            .find(quote)
            .ok_or_else(|| XfdfError::Parse(format!("unterminated attribute '{name}'")))?;
        attrs.push((name, unescape_xml(&value_start[..end])));
        rest = value_start[end + 1..].trim_start();
    }
    Ok(attrs)
}

pub(crate) fn attr_value<'a>(attrs: &'a [(String, String)], key: &str) -> Option<&'a str> {
    attrs
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}

pub(crate) fn parse_f32_list(raw: &str, sep: char) -> Result<Vec<f32>, XfdfError> {
    raw.split(sep)
        .filter(|s| !s.trim().is_empty())
        .map(|s| {
            s.trim()
                .parse::<f32>()
                .map_err(|_| XfdfError::Parse(format!("invalid number '{s}'")))
        })
        .collect()
}

pub(crate) fn parse_rect(raw: &str) -> Result<Rect, XfdfError> {
    let nums = parse_f32_list(raw, ',')?;
    if nums.len() != 4 {
        return Err(XfdfError::Parse(format!(
            "rect expects 4 floats, got {}",
            nums.len()
        )));
    }
    let (x1, x2) = (nums[0].min(nums[2]), nums[0].max(nums[2]));
    let (y1, y2) = (nums[1].min(nums[3]), nums[1].max(nums[3]));
    Ok(Rect {
        x: x1,
        y: y1,
        width: x2 - x1,
        height: y2 - y1,
    })
}

pub(crate) fn parse_quads(raw: Option<&str>) -> Result<Vec<Rect>, XfdfError> {
    let Some(coords) = raw else {
        return Ok(Vec::new());
    };
    let nums = parse_f32_list(coords, ',')?;
    if !nums.len().is_multiple_of(8) {
        return Err(XfdfError::Parse(format!(
            "coords expects multiples of 8 floats, got {}",
            nums.len()
        )));
    }
    Ok(nums
        .as_chunks::<8>()
        .0
        .iter()
        .map(|c| {
            let xs = [c[0], c[2], c[4], c[6]];
            let ys = [c[1], c[3], c[5], c[7]];
            let min_x = xs.into_iter().fold(f32::INFINITY, f32::min);
            let max_x = xs.into_iter().fold(f32::NEG_INFINITY, f32::max);
            let min_y = ys.into_iter().fold(f32::INFINITY, f32::min);
            let max_y = ys.into_iter().fold(f32::NEG_INFINITY, f32::max);
            Rect {
                x: min_x,
                y: min_y,
                width: max_x - min_x,
                height: max_y - min_y,
            }
        })
        .collect())
}

pub(crate) fn parse_gestures(body: &str) -> Result<Vec<Vec<Point>>, XfdfError> {
    let mut strokes = Vec::new();
    let mut rest = body;
    while let Some(start) = rest.find("<gesture>") {
        let after = &rest[start + "<gesture>".len()..];
        let end = after
            .find("</gesture>")
            .ok_or_else(|| XfdfError::Parse("unterminated <gesture> tag".to_string()))?;
        let mut points = Vec::new();
        for pair in after[..end].split(';').filter(|p| !p.trim().is_empty()) {
            let nums = parse_f32_list(pair, ',')?;
            if nums.len() != 2 {
                return Err(XfdfError::Parse(format!(
                    "gesture point expects 2 floats: '{pair}'"
                )));
            }
            points.push(Point {
                x: nums[0],
                y: nums[1],
            });
        }
        if !points.is_empty() {
            strokes.push(points);
        }
        rest = &after[end + "</gesture>".len()..];
    }
    Ok(strokes)
}

pub(crate) fn extract_raw_tag_text<'a>(body: &'a str, tag: &str) -> Option<(&'a str, bool)> {
    let prefix = format!("<{tag}");
    let mut from = 0;
    while let Some(rel) = body[from..].find(&prefix) {
        let pos = from + rel;
        let after = body[pos + prefix.len()..].chars().next();
        if matches!(after, Some('>' | ' ' | '\t' | '\n' | '\r')) {
            let tag_rest = &body[pos + prefix.len()..];
            let gt = find_tag_end(tag_rest)?;
            let start = pos + prefix.len() + gt + 1;
            let close = format!("</{tag}>");
            let end = body[start..].find(&close)? + start;
            let inner = &body[start..end];
            if let Some(cdata_start) = inner.strip_prefix("<![CDATA[")
                && let Some(cdata_end) = cdata_start.find("]]>")
            {
                return Some((&cdata_start[..cdata_end], true));
            }
            return Some((inner, false));
        }
        from = pos + prefix.len();
    }
    None
}

pub(crate) fn extract_tag_text(body: &str, tag: &str) -> Option<String> {
    let (inner, is_cdata) = extract_raw_tag_text(body, tag)?;
    Some(if is_cdata {
        inner.to_string()
    } else {
        unescape_xml(inner)
    })
}

pub(crate) fn parse_optional_f32(
    attrs: &[(String, String)],
    key: &str,
    default: f32,
) -> Result<f32, XfdfError> {
    match attr_value(attrs, key) {
        Some(raw) => raw
            .parse::<f32>()
            .map_err(|_| XfdfError::Parse(format!("invalid {key}: '{raw}'"))),
        None => Ok(default),
    }
}

pub(crate) fn parse_status(raw: &str) -> Option<AnnotationStatus> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "accepted" => Some(AnnotationStatus::Accepted),
        "rejected" => Some(AnnotationStatus::Rejected),
        "cancelled" => Some(AnnotationStatus::Cancelled),
        "completed" => Some(AnnotationStatus::Completed),
        "none" => Some(AnnotationStatus::None),
        _ => None,
    }
}

pub(crate) fn parse_point_attr(raw: Option<&str>, label: &str) -> Result<Point, XfdfError> {
    let text = raw.ok_or_else(|| XfdfError::Parse(format!("missing '{label}' attribute")))?;
    let nums = parse_f32_list(text, ',')?;
    if nums.len() != 2 {
        return Err(XfdfError::Parse(format!("{label} expects 2 floats")));
    }
    Ok(Point {
        x: nums[0],
        y: nums[1],
    })
}

pub(crate) fn parse_vertices(body: &str) -> Result<Vec<Point>, XfdfError> {
    let Some(raw) = extract_tag_text(body, "vertices") else {
        return Ok(Vec::new());
    };
    let mut points = Vec::new();
    for pair in raw.split(';').filter(|p| !p.trim().is_empty()) {
        let nums = parse_f32_list(pair, ',')?;
        if nums.len() != 2 {
            return Err(XfdfError::Parse(format!("invalid vertex '{pair}'")));
        }
        points.push(Point {
            x: nums[0],
            y: nums[1],
        });
    }
    Ok(points)
}

/// Extracts plain text from `<contents>`, falling back to stripped `<contents-richtext>`.
/// Tags inside `<contents-richtext>` are stripped BEFORE XML entities are decoded once (#1544).
/// Returns `(text, used_richtext_fallback)`.
pub(crate) fn extract_contents_text(body: &str) -> Option<(String, bool)> {
    if let Some(plain) = extract_tag_text(body, "contents")
        && !plain.is_empty()
    {
        return Some((plain, false));
    }
    if let Some((raw_rich, _is_cdata)) = extract_raw_tag_text(body, "contents-richtext") {
        let stripped = strip_markup_to_plain_text(raw_rich, unescape_xml);
        return Some((stripped, true));
    }
    extract_tag_text(body, "contents").map(|plain| (plain, false))
}

pub(crate) fn parse_pdf_or_iso_date(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    parse_strict_pdf_date(trimmed).or_else(|| parse_strict_iso_date(trimmed))
}

pub(crate) fn format_pdf_date(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.starts_with("D:") {
        return trimmed.to_string();
    }
    let digits: String = trimmed.chars().filter(char::is_ascii_digit).collect();
    if digits.len() >= 14 {
        let mut out = format!("D:{}", &digits[..14]);
        if let Some(tz_pos) = trimmed
            .get(19..)
            .and_then(|tail| tail.find(['Z', 'z', '+', '-']).map(|off| 19 + off))
        {
            let tz = &trimmed[tz_pos..];
            if tz.starts_with('Z') || tz.starts_with('z') {
                out.push('Z');
            } else {
                let sign = &tz[..1];
                let tz_digits: String = tz[1..].chars().filter(char::is_ascii_digit).collect();
                if tz_digits.len() >= 4 {
                    let _ = write!(out, "{sign}{}'{}'", &tz_digits[..2], &tz_digits[2..4]);
                } else if tz_digits.len() >= 2 {
                    let _ = write!(out, "{sign}{}'00'", &tz_digits[..2]);
                }
            }
        } else {
            out.push('Z');
        }
        return out;
    }
    trimmed.to_string()
}

pub(crate) fn next_xfdf_element(rest: &str) -> Result<Option<(&str, &str, &str, &str)>, XfdfError> {
    let mut cur = rest;
    while !cur.is_empty() {
        if let Some(after_comment) = cur.strip_prefix("<!--") {
            let end = after_comment
                .find("-->")
                .ok_or_else(|| XfdfError::Parse("unterminated XML comment".to_string()))?;
            cur = after_comment[end + 3..].trim_start();
            continue;
        }
        let lt = cur
            .find('<')
            .ok_or_else(|| XfdfError::Parse("unexpected text inside <annots>".to_string()))?;
        let tag_rest = &cur[lt + 1..];
        if let Some(after_comment) = tag_rest.strip_prefix("!--") {
            let end = after_comment
                .find("-->")
                .ok_or_else(|| XfdfError::Parse("unterminated XML comment".to_string()))?;
            cur = after_comment[end + 3..].trim_start();
            continue;
        }
        let tag_end = tag_rest
            .find(|c: char| c.is_whitespace() || c == '>' || c == '/')
            .ok_or_else(|| XfdfError::Parse("malformed annotation start tag".to_string()))?;
        let tag = &tag_rest[..tag_end];
        let after_tag = &tag_rest[tag_end..];
        let gt_idx = find_tag_end(after_tag)
            .ok_or_else(|| XfdfError::Parse(format!("unterminated <{tag}> start tag")))?;
        let raw_attrs = &after_tag[..gt_idx];
        if let Some(self_attrs) = raw_attrs.trim_end().strip_suffix('/') {
            return Ok(Some((
                tag,
                self_attrs,
                "",
                after_tag[gt_idx + 1..].trim_start(),
            )));
        }
        let close_tag = format!("</{tag}>");
        let body_rest = &after_tag[gt_idx + 1..];
        let end_idx = body_rest
            .find(&close_tag)
            .ok_or_else(|| XfdfError::Parse(format!("missing {close_tag} closing tag")))?;
        return Ok(Some((
            tag,
            raw_attrs,
            &body_rest[..end_idx],
            body_rest[end_idx + close_tag.len()..].trim_start(),
        )));
    }
    Ok(None)
}
