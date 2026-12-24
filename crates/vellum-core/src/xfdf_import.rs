use uuid::Uuid;

use crate::annotation::{Annotation, AnnotationKind, Color, Point, Rect};
use crate::image_url::is_safe_annotation_image_data_url;
use crate::xfdf::XfdfError;
use crate::xfdf_coords::{
    DEFAULT_PDF_PAGE_HEIGHT, DEFAULT_PDF_PAGE_WIDTH, normalize_annotation_coords, rect_from_points,
};
use crate::xfdf_parse::{
    attr_value, extract_tag_text, find_tag_end, parse_attrs, parse_f32_list, parse_gestures,
    parse_optional_f32, parse_point_attr, parse_quads, parse_rect, parse_status, parse_vertices,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkippedXfdfItem {
    pub tag: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct XfdfImportReport {
    pub annotations: Vec<Annotation>,
    pub skipped: Vec<SkippedXfdfItem>,
}

fn is_supported_tag(tag: &str) -> bool {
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
        "line" => {
            if attr_value(attrs, "start").is_some() && attr_value(attrs, "end").is_some() {
                Ok(AnnotationKind::Arrow {
                    start: parse_point_attr(attr_value(attrs, "start"), "start")?,
                    end: parse_point_attr(attr_value(attrs, "end"), "end")?,
                    stroke_width: parse_optional_f32(attrs, "width", 2.0)?,
                })
            } else {
                let vertices = parse_vertices(body)?;
                if vertices.len() < 2 {
                    return Err(XfdfError::Parse(
                        "line requires start/end attributes or at least 2 vertices".to_string(),
                    ));
                }
                Ok(AnnotationKind::Arrow {
                    start: vertices[0],
                    end: vertices[vertices.len() - 1],
                    stroke_width: parse_optional_f32(attrs, "width", 2.0)?,
                })
            }
        }
        "polygon" | "polyline" => Ok(AnnotationKind::Polygon {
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
            let safe_image = extract_tag_text(body, "imagedata")
                .filter(|u| is_safe_annotation_image_data_url(u));
            if let Some(label) = attr_value(attrs, "icon") {
                Ok(AnnotationKind::Stamp {
                    label: label.to_string(),
                    image_data_url: safe_image,
                })
            } else {
                Ok(AnnotationKind::Signature {
                    image_data_url: safe_image,
                })
            }
        }
        _ => Err(XfdfError::Parse(format!(
            "unsupported annotation tag <{tag}>"
        ))),
    }
}

fn resolve_element_rect(
    tag: &str,
    attrs: &[(String, String)],
    body: &str,
) -> Result<Rect, XfdfError> {
    if let Some(rect_raw) = attr_value(attrs, "rect") {
        return parse_rect(rect_raw);
    }
    let vertices = parse_vertices(body)?;
    if let Some(rect) = rect_from_points(&vertices) {
        return Ok(rect);
    }
    if tag == "line"
        && let (Some(s), Some(e)) = (attr_value(attrs, "start"), attr_value(attrs, "end"))
    {
        let p1 = parse_point_attr(Some(s), "start")?;
        let p2 = parse_point_attr(Some(e), "end")?;
        if let Some(rect) = rect_from_points(&[p1, p2]) {
            return Ok(rect);
        }
    }
    Err(XfdfError::Parse(format!(
        "<{tag}> missing 'rect' attribute"
    )))
}

fn parse_annotation_element(
    tag: &str,
    attr_str: &str,
    body: &str,
    page_width: f32,
    page_height: f32,
) -> Result<Annotation, XfdfError> {
    let attrs = parse_attrs(attr_str)?;
    let page_raw = attr_value(&attrs, "page")
        .ok_or_else(|| XfdfError::Parse(format!("<{tag}> missing 'page' attribute")))?;
    let page_index = page_raw
        .parse::<u32>()
        .map_err(|_| XfdfError::Parse(format!("invalid page index '{page_raw}'")))?;
    let rect = resolve_element_rect(tag, &attrs, body)?;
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
    let mut annot = Annotation {
        id,
        page_index,
        rect,
        color,
        author,
        created_at: None,
        in_reply_to,
        status,
        kind,
    };
    normalize_annotation_coords(&mut annot, page_width, page_height);
    Ok(annot)
}

/// Imports annotations from an ISO/PDFTron-style XFDF XML document.
pub fn import_xfdf(xml: &str) -> Result<Vec<Annotation>, XfdfError> {
    import_xfdf_with_report(xml).map(|report| report.annotations)
}

/// Imports annotations and reports any unsupported elements that were skipped.
pub fn import_xfdf_with_report(xml: &str) -> Result<XfdfImportReport, XfdfError> {
    import_xfdf_with_page_size(xml, DEFAULT_PDF_PAGE_WIDTH, DEFAULT_PDF_PAGE_HEIGHT)
}

/// Imports annotations using explicit PDF page dimensions for coordinate normalization.
pub fn import_xfdf_with_page_size(
    xml: &str,
    page_width: f32,
    page_height: f32,
) -> Result<XfdfImportReport, XfdfError> {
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
        return Ok(XfdfImportReport {
            annotations: Vec::new(),
            skipped: Vec::new(),
        });
    }
    let inner_start = &after_open[gt + 1..];
    let Some(close_pos) = inner_start.find("</annots>") else {
        return Err(XfdfError::Parse(
            "missing </annots> closing tag".to_string(),
        ));
    };

    let mut rest = inner_start[..close_pos].trim();
    let mut annotations = Vec::new();
    let mut skipped = Vec::new();
    while !rest.is_empty() {
        if let Some(after_comment) = rest.strip_prefix("<!--") {
            let end = after_comment
                .find("-->")
                .ok_or_else(|| XfdfError::Parse("unterminated XML comment".to_string()))?;
            rest = after_comment[end + 3..].trim_start();
            continue;
        }
        let lt = rest
            .find('<')
            .ok_or_else(|| XfdfError::Parse("unexpected text inside <annots>".to_string()))?;
        let tag_rest = &rest[lt + 1..];
        if let Some(after_comment) = tag_rest.strip_prefix("!--") {
            let end = after_comment
                .find("-->")
                .ok_or_else(|| XfdfError::Parse("unterminated XML comment".to_string()))?;
            rest = after_comment[end + 3..].trim_start();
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
        let (clean_attrs, body, next_rest) =
            if let Some(self_attrs) = raw_attrs.trim_end().strip_suffix('/') {
                (self_attrs, "", after_tag[gt_idx + 1..].trim_start())
            } else {
                let close_tag = format!("</{tag}>");
                let body_rest = &after_tag[gt_idx + 1..];
                let end_idx = body_rest
                    .find(&close_tag)
                    .ok_or_else(|| XfdfError::Parse(format!("missing {close_tag} closing tag")))?;
                (
                    raw_attrs,
                    &body_rest[..end_idx],
                    body_rest[end_idx + close_tag.len()..].trim_start(),
                )
            };
        if is_supported_tag(tag) {
            match parse_annotation_element(tag, clean_attrs, body, page_width, page_height) {
                Ok(annot) => annotations.push(annot),
                Err(err) => skipped.push(SkippedXfdfItem {
                    tag: tag.to_string(),
                    reason: err.to_string(),
                }),
            }
        } else {
            skipped.push(SkippedXfdfItem {
                tag: tag.to_string(),
                reason: format!("unsupported annotation tag <{tag}>"),
            });
        }
        rest = next_rest;
    }
    Ok(XfdfImportReport {
        annotations,
        skipped,
    })
}
