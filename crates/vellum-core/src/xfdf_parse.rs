use std::fmt::Write;

use crate::annotation::{AnnotationStatus, Point, Rect};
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

pub(crate) fn extract_tag_text(body: &str, tag: &str) -> Option<String> {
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
                return Some(cdata_start[..cdata_end].to_string());
            }
            return Some(unescape_xml(inner));
        }
        from = pos + prefix.len();
    }
    None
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

fn strip_markup_to_plain_text(raw: &str) -> String {
    let normalized = raw
        .replace("</p>", "\n")
        .replace("</P>", "\n")
        .replace("</div>", "\n")
        .replace("</DIV>", "\n")
        .replace("<br/>", "\n")
        .replace("<br />", "\n")
        .replace("<br>", "\n")
        .replace("<BR/>", "\n")
        .replace("<BR />", "\n")
        .replace("<BR>", "\n");
    let mut out = String::with_capacity(normalized.len());
    let mut in_tag = false;
    for ch in normalized.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    let decoded = unescape_xml(&out);
    decoded
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

/// Extracts plain text from `<contents>`, falling back to stripped `<contents-richtext>`.
/// Returns `(text, used_richtext_fallback)`.
pub(crate) fn extract_contents_text(body: &str) -> Option<(String, bool)> {
    if let Some(plain) = extract_tag_text(body, "contents")
        && !plain.is_empty()
    {
        return Some((plain, false));
    }
    if let Some(rich) = extract_tag_text(body, "contents-richtext") {
        let stripped = strip_markup_to_plain_text(&rich);
        return Some((stripped, true));
    }
    extract_tag_text(body, "contents").map(|plain| (plain, false))
}

fn parse_pdf_date_to_iso(raw: &str) -> Option<String> {
    let body = raw.strip_prefix("D:")?;
    let bytes = body.as_bytes();
    if bytes.len() < 8 || !bytes[..8].iter().all(u8::is_ascii_digit) {
        return None;
    }
    let y = &body[0..4];
    let mo = &body[4..6];
    let d = &body[6..8];
    let hh = if bytes.len() >= 10 && bytes[8..10].iter().all(u8::is_ascii_digit) {
        &body[8..10]
    } else {
        "00"
    };
    let mm = if bytes.len() >= 12 && bytes[10..12].iter().all(u8::is_ascii_digit) {
        &body[10..12]
    } else {
        "00"
    };
    let ss = if bytes.len() >= 14 && bytes[12..14].iter().all(u8::is_ascii_digit) {
        &body[12..14]
    } else {
        "00"
    };
    let tz_raw = if bytes.len() > 14 { &body[14..] } else { "Z" };
    let tz = if tz_raw.is_empty() || tz_raw == "Z" || tz_raw == "z" {
        "Z".to_string()
    } else if (tz_raw.starts_with('+') || tz_raw.starts_with('-')) && tz_raw.len() >= 3 {
        let cleaned: String = tz_raw[1..].chars().filter(char::is_ascii_digit).collect();
        if cleaned.len() >= 4 {
            format!("{}{}:{}", &tz_raw[..1], &cleaned[..2], &cleaned[2..4])
        } else {
            format!("{}{}:00", &tz_raw[..1], &cleaned[..2])
        }
    } else {
        "Z".to_string()
    };
    Some(format!("{y}-{mo}-{d}T{hh}:{mm}:{ss}{tz}"))
}

pub(crate) fn parse_pdf_or_iso_date(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(iso) = parse_pdf_date_to_iso(trimmed) {
        return Some(iso);
    }
    if trimmed.len() >= 10
        && trimmed.as_bytes().get(4) == Some(&b'-')
        && trimmed.as_bytes().get(7) == Some(&b'-')
    {
        return Some(trimmed.to_string());
    }
    None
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
