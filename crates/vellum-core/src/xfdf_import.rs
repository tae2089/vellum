use uuid::Uuid;

use crate::annotation::{Annotation, AnnotationKind, AnnotationStatus, Color, Point, Rect};
use crate::xfdf::{XfdfError, unescape_xml};

fn parse_attrs(raw: &str) -> Result<Vec<(String, String)>, XfdfError> {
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

fn attr_value<'a>(attrs: &'a [(String, String)], key: &str) -> Option<&'a str> {
    attrs
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}

fn parse_f32_list(raw: &str, sep: char) -> Result<Vec<f32>, XfdfError> {
    raw.split(sep)
        .filter(|s| !s.trim().is_empty())
        .map(|s| {
            s.trim()
                .parse::<f32>()
                .map_err(|_| XfdfError::Parse(format!("invalid number '{s}'")))
        })
        .collect()
}

fn parse_rect(raw: &str) -> Result<Rect, XfdfError> {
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

fn parse_quads(raw: Option<&str>) -> Result<Vec<Rect>, XfdfError> {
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

fn parse_gestures(body: &str) -> Result<Vec<Vec<Point>>, XfdfError> {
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

fn extract_tag_text(body: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = body.find(&open)? + open.len();
    let end = body[start..].find(&close)? + start;
    Some(unescape_xml(&body[start..end]))
}

fn parse_optional_f32(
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

fn parse_status(raw: &str) -> Option<AnnotationStatus> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "accepted" => Some(AnnotationStatus::Accepted),
        "rejected" => Some(AnnotationStatus::Rejected),
        "cancelled" => Some(AnnotationStatus::Cancelled),
        "completed" => Some(AnnotationStatus::Completed),
        "none" => Some(AnnotationStatus::None),
        _ => None,
    }
}

fn parse_point_attr(raw: Option<&str>, label: &str) -> Result<Point, XfdfError> {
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

fn parse_vertices(body: &str) -> Result<Vec<Point>, XfdfError> {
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

fn build_kind(
    tag: &str,
    attrs: &[(String, String)],
    body: &str,
) -> Result<AnnotationKind, XfdfError> {
    match tag {
        "highlight" => Ok(AnnotationKind::Highlight {
            quads: parse_quads(attr_value(attrs, "coords"))?,
        }),
        "underline" => Ok(AnnotationKind::Underline {
            quads: parse_quads(attr_value(attrs, "coords"))?,
        }),
        "strikeout" => Ok(AnnotationKind::StrikeOut {
            quads: parse_quads(attr_value(attrs, "coords"))?,
        }),
        "square" if attr_value(attrs, "style") == Some("cloudy") => Ok(AnnotationKind::Cloud {
            stroke_width: parse_optional_f32(attrs, "width", 1.5)?,
        }),
        "square" => Ok(AnnotationKind::Rectangle {
            stroke_width: parse_optional_f32(attrs, "width", 1.0)?,
            fill: attr_value(attrs, "interior-color")
                .and_then(|hex| Color::from_hex_and_opacity(hex, 1.0)),
        }),
        "line" => Ok(AnnotationKind::Arrow {
            start: parse_point_attr(attr_value(attrs, "start"), "start")?,
            end: parse_point_attr(attr_value(attrs, "end"), "end")?,
            stroke_width: parse_optional_f32(attrs, "width", 2.0)?,
        }),
        "polygon" => Ok(AnnotationKind::Polygon {
            vertices: parse_vertices(body)?,
            stroke_width: parse_optional_f32(attrs, "width", 2.0)?,
        }),
        "ink" => Ok(AnnotationKind::Ink {
            strokes: parse_gestures(body)?,
            stroke_width: parse_optional_f32(attrs, "width", 2.0)?,
        }),
        "freetext" if attr_value(attrs, "intent") == Some("FreeTextCallout") => {
            let nums = parse_f32_list(attr_value(attrs, "callout").unwrap_or("0,0,0,0"), ',')?;
            if nums.len() != 4 {
                return Err(XfdfError::Parse("callout expects 4 floats".to_string()));
            }
            Ok(AnnotationKind::Callout {
                text: extract_tag_text(body, "contents").unwrap_or_default(),
                anchor: Point {
                    x: nums[0],
                    y: nums[1],
                },
                knee: Point {
                    x: nums[2],
                    y: nums[3],
                },
            })
        }
        "freetext" => Ok(AnnotationKind::FreeText {
            text: extract_tag_text(body, "contents").unwrap_or_default(),
            font_size: parse_optional_f32(attrs, "fontsize", 12.0)?,
        }),
        "text" => Ok(AnnotationKind::Note {
            contents: extract_tag_text(body, "contents").unwrap_or_default(),
        }),
        "redact" => Ok(AnnotationKind::Redact {
            overlay_text: extract_tag_text(body, "contents"),
            applied: false,
        }),
        "watermark" => Ok(AnnotationKind::Watermark {
            text: extract_tag_text(body, "contents").unwrap_or_default(),
            opacity: parse_optional_f32(attrs, "wm-opacity", 0.2)?,
            rotation_deg: parse_optional_f32(attrs, "rotation", -35.0)?,
        }),
        "stamp" => {
            if let Some(label) = attr_value(attrs, "icon") {
                Ok(AnnotationKind::Stamp {
                    label: label.to_string(),
                    image_data_url: extract_tag_text(body, "imagedata"),
                })
            } else {
                Ok(AnnotationKind::Signature {
                    image_data_url: extract_tag_text(body, "imagedata"),
                })
            }
        }
        _ => Err(XfdfError::Parse(format!(
            "unsupported annotation tag <{tag}>"
        ))),
    }
}

fn parse_annotation_element(
    tag: &str,
    attr_str: &str,
    body: &str,
) -> Result<Annotation, XfdfError> {
    let attrs = parse_attrs(attr_str)?;
    let page_raw = attr_value(&attrs, "page")
        .ok_or_else(|| XfdfError::Parse(format!("<{tag}> missing 'page' attribute")))?;
    let page_index = page_raw
        .parse::<u32>()
        .map_err(|_| XfdfError::Parse(format!("invalid page index '{page_raw}'")))?;
    let rect_raw = attr_value(&attrs, "rect")
        .ok_or_else(|| XfdfError::Parse(format!("<{tag}> missing 'rect' attribute")))?;
    let rect = parse_rect(rect_raw)?;
    let opacity = parse_optional_f32(&attrs, "opacity", 1.0)?;
    let color = attr_value(&attrs, "color")
        .and_then(|hex| Color::from_hex_and_opacity(hex, opacity))
        .unwrap_or(Color {
            r: 255,
            g: 235,
            b: 59,
            a: 255,
        });
    let id = attr_value(&attrs, "name")
        .filter(|s| !s.is_empty())
        .map_or_else(|| Uuid::new_v4().to_string(), ToString::to_string);
    let author = attr_value(&attrs, "title").map(ToString::to_string);
    let in_reply_to = attr_value(&attrs, "inreplyto")
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let status = attr_value(&attrs, "state").and_then(parse_status);
    let kind = build_kind(tag, &attrs, body)?;
    Ok(Annotation {
        id,
        page_index,
        rect,
        color,
        author,
        created_at: None,
        in_reply_to,
        status,
        kind,
    })
}

/// Imports annotations from an ISO/PDFTron-style XFDF XML document.
pub fn import_xfdf(xml: &str) -> Result<Vec<Annotation>, XfdfError> {
    if !xml.contains("<xfdf") || !xml.contains("</xfdf>") {
        return Err(XfdfError::Parse("missing <xfdf> root element".to_string()));
    }
    let Some(annots_pos) = xml.find("<annots") else {
        return Err(XfdfError::Parse("missing <annots> element".to_string()));
    };
    let after_open = &xml[annots_pos + "<annots".len()..];
    let Some(gt) = after_open.find('>') else {
        return Err(XfdfError::Parse(
            "unterminated <annots> start tag".to_string(),
        ));
    };
    if after_open[..gt].trim_end().ends_with('/') {
        return Ok(Vec::new());
    }
    let inner_start = &after_open[gt + 1..];
    let Some(close_pos) = inner_start.find("</annots>") else {
        return Err(XfdfError::Parse(
            "missing </annots> closing tag".to_string(),
        ));
    };

    let mut rest = inner_start[..close_pos].trim();
    let mut results = Vec::new();
    while !rest.is_empty() {
        let lt = rest
            .find('<')
            .ok_or_else(|| XfdfError::Parse("unexpected text inside <annots>".to_string()))?;
        let tag_rest = &rest[lt + 1..];
        let tag_end = tag_rest
            .find(|c: char| c.is_whitespace() || c == '>' || c == '/')
            .ok_or_else(|| XfdfError::Parse("malformed annotation start tag".to_string()))?;
        let tag = &tag_rest[..tag_end];
        let after_tag = &tag_rest[tag_end..];
        let gt_idx = after_tag
            .find('>')
            .ok_or_else(|| XfdfError::Parse(format!("unterminated <{tag}> start tag")))?;
        let raw_attrs = &after_tag[..gt_idx];
        if let Some(clean_attrs) = raw_attrs.trim_end().strip_suffix('/') {
            results.push(parse_annotation_element(tag, clean_attrs, "")?);
            rest = after_tag[gt_idx + 1..].trim_start();
        } else {
            let close_tag = format!("</{tag}>");
            let body_rest = &after_tag[gt_idx + 1..];
            let end_idx = body_rest
                .find(&close_tag)
                .ok_or_else(|| XfdfError::Parse(format!("missing {close_tag} closing tag")))?;
            results.push(parse_annotation_element(
                tag,
                raw_attrs,
                &body_rest[..end_idx],
            )?);
            rest = body_rest[end_idx + close_tag.len()..].trim_start();
        }
    }
    Ok(results)
}
