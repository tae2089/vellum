use std::fmt::Write;

use thiserror::Error;

use crate::annotation::{Annotation, AnnotationKind, AnnotationStatus, Point, Rect};
pub use crate::xfdf_import::{
    SkippedXfdfItem, XfdfImportReport, import_xfdf, import_xfdf_with_page_size,
    import_xfdf_with_report,
};

#[derive(Debug, Error)]
pub enum XfdfError {
    #[error("invalid XFDF document: {0}")]
    Parse(String),
}

fn escape_xml(input: &str) -> String {
    input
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
    let ch = char::from_u32(code)?;
    Some((ch, &body[semi + 1..]))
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
            out.push(ch);
            rest = after;
        } else {
            out.push('&');
            rest = &tail[1..];
        }
    }
    out.push_str(rest);
    out
}

fn write_quads(out: &mut String, quads: &[Rect]) {
    if quads.is_empty() {
        return;
    }
    out.push_str(" coords=\"");
    for (idx, q) in quads.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        let (x1, y1, x2, y2) = (q.x, q.y, q.x + q.width, q.y + q.height);
        let _ = write!(
            out,
            "{x1:.4},{y1:.4},{x2:.4},{y1:.4},{x1:.4},{y2:.4},{x2:.4},{y2:.4}"
        );
    }
    out.push('"');
}

fn write_ink_gestures(out: &mut String, strokes: &[Vec<Point>]) {
    out.push_str("<inklist>");
    for stroke in strokes {
        out.push_str("<gesture>");
        for (idx, pt) in stroke.iter().enumerate() {
            if idx > 0 {
                out.push(';');
            }
            let _ = write!(out, "{:.4},{:.4}", pt.x, pt.y);
        }
        out.push_str("</gesture>");
    }
    out.push_str("</inklist>");
}

fn status_to_xfdf(status: AnnotationStatus) -> &'static str {
    match status {
        AnnotationStatus::Accepted => "Accepted",
        AnnotationStatus::Rejected => "Rejected",
        AnnotationStatus::Cancelled => "Cancelled",
        AnnotationStatus::Completed => "Completed",
        AnnotationStatus::None => "None",
    }
}

fn annotation_tag(kind: &AnnotationKind) -> &'static str {
    match kind {
        AnnotationKind::Highlight { .. } => "highlight",
        AnnotationKind::Underline { .. } => "underline",
        AnnotationKind::StrikeOut { .. } => "strikeout",
        AnnotationKind::Ink { .. } => "ink",
        AnnotationKind::Rectangle { .. } | AnnotationKind::Cloud { .. } => "square",
        AnnotationKind::FreeText { .. } | AnnotationKind::Callout { .. } => "freetext",
        AnnotationKind::Note { .. } => "text",
        AnnotationKind::Redact { .. } => "redact",
        AnnotationKind::Signature { .. } | AnnotationKind::Stamp { .. } => "stamp",
        AnnotationKind::Watermark { .. } => "watermark",
        AnnotationKind::Arrow { .. } => "line",
        AnnotationKind::Polygon { .. } => "polygon",
    }
}

fn write_polygon_vertices(out: &mut String, tag: &str, vertices: &[Point], stroke_width: f32) {
    let _ = write!(out, " width=\"{stroke_width:.4}\"><vertices>");
    for (idx, v) in vertices.iter().enumerate() {
        if idx > 0 {
            out.push(';');
        }
        let _ = write!(out, "{:.4},{:.4}", v.x, v.y);
    }
    let _ = writeln!(out, "</vertices></{tag}>");
}

fn write_stamp_body(out: &mut String, tag: &str, label: &str, image_data_url: Option<&str>) {
    let _ = write!(out, " subject=\"Stamp\" icon=\"{}\"", escape_xml(label));
    if let Some(url) = image_data_url {
        let _ = writeln!(out, "><imagedata>{}</imagedata></{tag}>", escape_xml(url));
    } else {
        out.push_str(" />\n");
    }
}

fn write_annotation_body(out: &mut String, tag: &str, kind: &AnnotationKind) {
    match kind {
        AnnotationKind::Highlight { quads }
        | AnnotationKind::Underline { quads }
        | AnnotationKind::StrikeOut { quads } => {
            write_quads(out, quads);
            out.push_str(" />\n");
        }
        AnnotationKind::Rectangle { stroke_width, fill } => {
            let _ = write!(out, " width=\"{stroke_width:.4}\"");
            if let Some(fill_color) = fill {
                let _ = write!(out, " interior-color=\"{}\"", fill_color.to_hex_rgb());
            }
            out.push_str(" />\n");
        }
        AnnotationKind::Cloud { stroke_width } => {
            let _ = writeln!(out, " style=\"cloudy\" width=\"{stroke_width:.4}\" />");
        }
        AnnotationKind::Arrow {
            start,
            end,
            stroke_width,
        } => {
            let _ = writeln!(
                out,
                " start=\"{:.4},{:.4}\" end=\"{:.4},{:.4}\" head=\"OpenArrow\" width=\"{stroke_width:.4}\" />",
                start.x, start.y, end.x, end.y
            );
        }
        AnnotationKind::Polygon {
            vertices,
            stroke_width,
        } => write_polygon_vertices(out, tag, vertices, *stroke_width),
        AnnotationKind::Ink {
            strokes,
            stroke_width,
        } => {
            let _ = write!(out, " width=\"{stroke_width:.4}\">");
            write_ink_gestures(out, strokes);
            let _ = writeln!(out, "</{tag}>");
        }
        AnnotationKind::FreeText { text, font_size } => {
            let _ = writeln!(
                out,
                " fontsize=\"{font_size:.2}\"><contents>{}</contents></{tag}>",
                escape_xml(text),
            );
        }
        AnnotationKind::Callout { text, anchor, knee } => {
            let _ = writeln!(
                out,
                " intent=\"FreeTextCallout\" callout=\"{:.4},{:.4},{:.4},{:.4}\"><contents>{}</contents></{tag}>",
                anchor.x,
                anchor.y,
                knee.x,
                knee.y,
                escape_xml(text),
            );
        }
        AnnotationKind::Note { contents } => {
            let _ = writeln!(
                out,
                "><contents>{}</contents></{tag}>",
                escape_xml(contents)
            );
        }
        AnnotationKind::Watermark {
            text,
            opacity,
            rotation_deg,
        } => {
            let _ = writeln!(
                out,
                " wm-opacity=\"{opacity:.2}\" rotation=\"{rotation_deg:.2}\"><contents>{}</contents></{tag}>",
                escape_xml(text),
            );
        }
        AnnotationKind::Stamp {
            label,
            image_data_url,
        } => write_stamp_body(out, tag, label, image_data_url.as_deref()),
        AnnotationKind::Signature {
            image_data_url: Some(url),
        } => {
            let _ = writeln!(out, "><imagedata>{}</imagedata></{tag}>", escape_xml(url));
        }
        _ => out.push_str(" />\n"),
    }
}

/// Exports Vellum annotations to PDFTron/ISO-standard XFDF XML.
pub fn export_xfdf(annotations: &[Annotation]) -> String {
    let mut out = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
         <xfdf xmlns=\"http://ns.adobe.com/xfdf/\" xml:space=\"preserve\">\n\
         \x20\x20<annots>\n",
    );

    for annot in annotations {
        let tag = annotation_tag(&annot.kind);
        let (x1, y1) = (annot.rect.x, annot.rect.y);
        let (x2, y2) = (x1 + annot.rect.width, y1 + annot.rect.height);
        let _ = write!(
            out,
            "    <{tag} page=\"{}\" name=\"{}\" rect=\"{x1:.4},{y1:.4},{x2:.4},{y2:.4}\" color=\"{}\" opacity=\"{:.2}\"",
            annot.page_index,
            escape_xml(&annot.id),
            annot.color.to_hex_rgb(),
            annot.color.opacity(),
        );
        if let Some(author) = &annot.author {
            let _ = write!(out, " title=\"{}\"", escape_xml(author));
        }
        if let Some(reply_to) = &annot.in_reply_to {
            let _ = write!(out, " inreplyto=\"{}\"", escape_xml(reply_to));
        }
        if let Some(status) = annot.status {
            let _ = write!(out, " state=\"{}\"", status_to_xfdf(status));
        }
        write_annotation_body(&mut out, tag, &annot.kind);
    }

    out.push_str("  </annots>\n</xfdf>\n");
    out
}
