use crate::annotation::{AnnotationKind, Color, Point};
use crate::image_url::is_safe_annotation_image_data_url;
use crate::xfdf::XfdfError;
use crate::xfdf::style::{normalize_line_ending, parse_default_appearance, parse_default_style};
use crate::xfdf_import::ImportContext;
use crate::xfdf_parse::{
    attr_value, extract_tag_text, parse_f32_list, parse_gestures, parse_optional_f32,
    parse_point_attr, parse_quads, parse_vertices,
};

fn build_line_kind(
    tag: &str,
    attrs: &[(String, String)],
    body: &str,
    ctx: &mut ImportContext<'_>,
) -> Result<AnnotationKind, XfdfError> {
    let head = Some(normalize_line_ending(attr_value(attrs, "head")));
    let tail = Some(normalize_line_ending(attr_value(attrs, "tail")));
    let stroke_width = parse_optional_f32(attrs, "width", 2.0)?;
    if attr_value(attrs, "start").is_some() && attr_value(attrs, "end").is_some() {
        return Ok(AnnotationKind::Arrow {
            start: parse_point_attr(attr_value(attrs, "start"), "start")?,
            end: parse_point_attr(attr_value(attrs, "end"), "end")?,
            stroke_width,
            head,
            tail,
        });
    }
    let vertices = parse_vertices(body)?;
    if vertices.len() < 2 {
        return Err(XfdfError::Parse(
            "line requires start/end attributes or at least 2 vertices".to_string(),
        ));
    }
    if vertices.len() > 2 {
        ctx.warn(tag, "simplified line with >2 vertices to start/end arrow");
    }
    Ok(AnnotationKind::Arrow {
        start: vertices[0],
        end: vertices[vertices.len() - 1],
        stroke_width,
        head,
        tail,
    })
}

fn build_stamp_kind(
    tag: &str,
    attrs: &[(String, String)],
    body: &str,
    ctx: &mut ImportContext<'_>,
) -> AnnotationKind {
    let raw_image = extract_tag_text(body, "imagedata");
    let safe_image = raw_image
        .clone()
        .filter(|u| is_safe_annotation_image_data_url(u));
    if raw_image.is_some() && safe_image.is_none() {
        ctx.warn(tag, "dropped unsafe imagedata URL");
    }
    if let Some(label) = attr_value(attrs, "icon") {
        AnnotationKind::Stamp {
            label: label.to_string(),
            image_data_url: safe_image,
        }
    } else {
        AnnotationKind::Signature {
            image_data_url: safe_image,
        }
    }
}

fn resolve_freetext_style(attrs: &[(String, String)]) -> (Option<f32>, Option<Color>) {
    let (appearance_size, appearance_color) =
        attr_value(attrs, "defaultappearance").map_or((None, None), parse_default_appearance);
    let (css_size, css_color) =
        attr_value(attrs, "defaultstyle").map_or((None, None), parse_default_style);
    (appearance_size.or(css_size), appearance_color.or(css_color))
}

fn build_freetext_kind(
    tag: &str,
    attrs: &[(String, String)],
    body: &str,
    ctx: &mut ImportContext<'_>,
) -> Result<(AnnotationKind, Option<Color>), XfdfError> {
    let (style_size, style_color) = resolve_freetext_style(attrs);
    if attr_value(attrs, "intent") == Some("FreeTextCallout") {
        let nums = parse_f32_list(attr_value(attrs, "callout").unwrap_or("0,0,0,0"), ',')?;
        if nums.len() != 4 {
            return Err(XfdfError::Parse("callout expects 4 floats".to_string()));
        }
        let text = ctx.read_contents(tag, body).unwrap_or_default();
        return Ok((
            AnnotationKind::Callout {
                text,
                anchor: Point {
                    x: nums[0],
                    y: nums[1],
                },
                knee: Point {
                    x: nums[2],
                    y: nums[3],
                },
            },
            style_color,
        ));
    }
    let font_size = parse_optional_f32(attrs, "fontsize", style_size.unwrap_or(12.0))?;
    let text = ctx.read_contents(tag, body).unwrap_or_default();
    Ok((AnnotationKind::FreeText { text, font_size }, style_color))
}

fn build_square_kind(
    attrs: &[(String, String)],
    body: &str,
    ctx: &mut ImportContext<'_>,
) -> Result<AnnotationKind, XfdfError> {
    ctx.check_dropped_contents("square", body);
    if attr_value(attrs, "style") == Some("cloudy") {
        return Ok(AnnotationKind::Cloud {
            stroke_width: parse_optional_f32(attrs, "width", 1.5)?,
        });
    }
    let fill_fallback = parse_optional_f32(attrs, "fill-opacity", 1.0)?;
    let fill_opacity = parse_optional_f32(attrs, "interior-opacity", fill_fallback)?;
    let fill = attr_value(attrs, "interior-color")
        .and_then(|h| Color::from_hex_and_opacity(h, fill_opacity));
    Ok(AnnotationKind::Rectangle {
        stroke_width: parse_optional_f32(attrs, "width", 1.0)?,
        fill,
    })
}

pub(crate) fn build_kind(
    tag: &str,
    attrs: &[(String, String)],
    body: &str,
    ctx: &mut ImportContext<'_>,
) -> Result<(AnnotationKind, Option<Color>), XfdfError> {
    match tag {
        "highlight" | "underline" | "strikeout" => {
            ctx.check_dropped_contents(tag, body);
            let quads = parse_quads(attr_value(attrs, "coords"))?;
            let kind = match tag {
                "highlight" => AnnotationKind::Highlight { quads },
                "underline" => AnnotationKind::Underline { quads },
                _ => AnnotationKind::StrikeOut { quads },
            };
            Ok((kind, None))
        }
        "square" => Ok((build_square_kind(attrs, body, ctx)?, None)),
        "line" => {
            ctx.check_dropped_contents(tag, body);
            Ok((build_line_kind(tag, attrs, body, ctx)?, None))
        }
        "polygon" | "polyline" => {
            ctx.check_dropped_contents(tag, body);
            Ok((
                AnnotationKind::Polygon {
                    vertices: parse_vertices(body)?,
                    stroke_width: parse_optional_f32(attrs, "width", 2.0)?,
                    closed: tag == "polygon",
                },
                None,
            ))
        }
        "ink" => {
            ctx.check_dropped_contents(tag, body);
            Ok((
                AnnotationKind::Ink {
                    strokes: parse_gestures(body)?,
                    stroke_width: parse_optional_f32(attrs, "width", 2.0)?,
                },
                None,
            ))
        }
        "freetext" => build_freetext_kind(tag, attrs, body, ctx),
        "text" => Ok((
            AnnotationKind::Note {
                contents: ctx.read_contents(tag, body).unwrap_or_default(),
            },
            None,
        )),
        "redact" => Ok((
            AnnotationKind::Redact {
                overlay_text: ctx.read_contents(tag, body),
                applied: false,
            },
            None,
        )),
        "watermark" => Ok((
            AnnotationKind::Watermark {
                text: ctx.read_contents(tag, body).unwrap_or_default(),
                opacity: parse_optional_f32(attrs, "wm-opacity", 0.2)?,
                rotation_deg: parse_optional_f32(attrs, "rotation", -35.0)?,
            },
            None,
        )),
        "stamp" => {
            ctx.check_dropped_contents(tag, body);
            Ok((build_stamp_kind(tag, attrs, body, ctx), None))
        }
        _ => Err(XfdfError::Parse(format!(
            "unsupported annotation tag <{tag}>"
        ))),
    }
}
