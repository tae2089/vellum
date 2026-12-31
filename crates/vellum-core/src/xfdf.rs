use std::fmt::Write;

use thiserror::Error;

use crate::annotation::{Annotation, AnnotationKind, AnnotationStatus, Color, Point, Rect};
use crate::xfdf_coords::{
    DEFAULT_PDF_PAGE_HEIGHT, DEFAULT_PDF_PAGE_WIDTH, PdfPageGeometry, denorm_point_geom,
    denorm_rect_geom, width_to_pdf_pt,
};
pub use crate::xfdf_import::{
    SkippedXfdfItem, XfdfImportReport, import_xfdf, import_xfdf_with_page_size,
    import_xfdf_with_page_sizes, import_xfdf_with_page_sizes_and_count, import_xfdf_with_report,
};
use crate::xfdf_parse::format_pdf_date;

pub(crate) mod date_text;
pub(crate) mod kind;
pub(crate) mod style;
pub(crate) use self::style::unescape_xml;
use self::style::{
    escape_xml, format_default_appearance, format_default_style, normalize_line_ending,
};

#[derive(Debug, Error)]
pub enum XfdfError {
    #[error("invalid XFDF document: {0}")]
    Parse(String),
}

fn write_quads(out: &mut String, quads: &[Rect], geom: PdfPageGeometry) {
    if quads.is_empty() {
        return;
    }
    out.push_str(" coords=\"");
    for (idx, q) in quads.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        let (x1, y_bottom, x2, y_top) = denorm_rect_geom(*q, geom);
        let _ = write!(
            out,
            "{x1:.4},{y_top:.4},{x2:.4},{y_top:.4},{x1:.4},{y_bottom:.4},{x2:.4},{y_bottom:.4}"
        );
    }
    out.push('"');
}

fn write_ink_gestures(out: &mut String, strokes: &[Vec<Point>], geom: PdfPageGeometry) {
    out.push_str("<inklist>");
    for stroke in strokes {
        out.push_str("<gesture>");
        for (idx, pt) in stroke.iter().enumerate() {
            if idx > 0 {
                out.push(';');
            }
            let p = denorm_point_geom(*pt, geom);
            let _ = write!(out, "{:.4},{:.4}", p.x, p.y);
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
        AnnotationKind::Polygon { closed: false, .. } => "polyline",
        AnnotationKind::Polygon { closed: true, .. } => "polygon",
    }
}

fn visual_page_width(geom: PdfPageGeometry) -> f32 {
    let cw = geom.crop_box[2] - geom.crop_box[0];
    let ch = geom.crop_box[3] - geom.crop_box[1];
    if matches!(geom.rotation % 360, 90 | 270) {
        ch
    } else {
        cw
    }
}

fn write_polygon_vertices(
    out: &mut String,
    tag: &str,
    vertices: &[Point],
    stroke_width: f32,
    geom: PdfPageGeometry,
) {
    let w_pt = width_to_pdf_pt(stroke_width, visual_page_width(geom));
    let _ = write!(out, " width=\"{w_pt:.4}\"><vertices>");
    for (idx, v) in vertices.iter().enumerate() {
        if idx > 0 {
            out.push(';');
        }
        let p = denorm_point_geom(*v, geom);
        let _ = write!(out, "{:.4},{:.4}", p.x, p.y);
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

/// Adds a shape's note to the element just written, whether it has a body or not (#2466).
fn add_shape_note(out: &mut String, tag: &str, text: &str) {
    let end = format!("</{tag}>\n");
    if out.ends_with(" />\n") {
        out.truncate(out.len() - " />\n".len());
        write_contents_body(out, tag, text);
    } else if out.ends_with(&end) && !out.ends_with(&format!("</contents>{end}")) {
        out.truncate(out.len() - end.len());
        let _ = writeln!(out, "<contents>{}</contents></{tag}>", escape_xml(text));
    }
}

fn write_contents_body(out: &mut String, tag: &str, text: &str) {
    let _ = writeln!(out, "><contents>{}</contents></{tag}>", escape_xml(text));
}

fn write_arrow_body(
    out: &mut String,
    start: Point,
    end: Point,
    stroke_width: f32,
    head: Option<&str>,
    tail: Option<&str>,
    geom: PdfPageGeometry,
) {
    let s = denorm_point_geom(start, geom);
    let e = denorm_point_geom(end, geom);
    let w_pt = width_to_pdf_pt(stroke_width, visual_page_width(geom));
    let (head_val, tail_val) = if head.is_none() && tail.is_none() {
        ("None".to_string(), "OpenArrow".to_string())
    } else {
        (normalize_line_ending(head), normalize_line_ending(tail))
    };
    let _ = writeln!(
        out,
        " start=\"{:.4},{:.4}\" end=\"{:.4},{:.4}\" head=\"{}\" tail=\"{}\" width=\"{w_pt:.4}\" />",
        s.x,
        s.y,
        e.x,
        e.y,
        escape_xml(&head_val),
        escape_xml(&tail_val),
    );
}

fn write_freetext_body(out: &mut String, tag: &str, color: Color, text: &str, font_size: f32) {
    let da = format_default_appearance(color, font_size);
    let ds = format_default_style(color, font_size);
    let _ = writeln!(
        out,
        " fontsize=\"{font_size:.2}\" defaultappearance=\"{}\" defaultstyle=\"{}\"><contents>{}</contents></{tag}>",
        escape_xml(&da),
        escape_xml(&ds),
        escape_xml(text),
    );
}

fn write_annotation_body(
    out: &mut String,
    tag: &str,
    color: Color,
    kind: &AnnotationKind,
    geom: PdfPageGeometry,
) {
    let vw = visual_page_width(geom);
    match kind {
        AnnotationKind::Highlight { quads }
        | AnnotationKind::Underline { quads }
        | AnnotationKind::StrikeOut { quads } => {
            write_quads(out, quads, geom);
            out.push_str(" />\n");
        }
        AnnotationKind::Rectangle { stroke_width, fill } => {
            let w_pt = width_to_pdf_pt(*stroke_width, vw);
            let _ = write!(out, " width=\"{w_pt:.4}\"");
            if let Some(fill_color) = fill {
                let _ = write!(out, " interior-color=\"{}\"", fill_color.to_hex_rgb());
                if fill_color.a < 255 {
                    let _ = write!(out, " interior-opacity=\"{:.4}\"", fill_color.opacity());
                }
            }
            out.push_str(" />\n");
        }
        AnnotationKind::Cloud { stroke_width } => {
            let _ = writeln!(
                out,
                " style=\"cloudy\" width=\"{:.4}\" />",
                width_to_pdf_pt(*stroke_width, vw)
            );
        }
        AnnotationKind::Arrow {
            start,
            end,
            stroke_width,
            head,
            tail,
        } => write_arrow_body(
            out,
            *start,
            *end,
            *stroke_width,
            head.as_deref(),
            tail.as_deref(),
            geom,
        ),
        AnnotationKind::Polygon {
            vertices,
            stroke_width,
            ..
        } => write_polygon_vertices(out, tag, vertices, *stroke_width, geom),
        AnnotationKind::Ink {
            strokes,
            stroke_width,
        } => {
            let _ = write!(out, " width=\"{:.4}\">", width_to_pdf_pt(*stroke_width, vw));
            write_ink_gestures(out, strokes, geom);
            let _ = writeln!(out, "</{tag}>");
        }
        AnnotationKind::FreeText { text, font_size } => {
            write_freetext_body(out, tag, color, text, *font_size);
        }
        AnnotationKind::Callout { text, anchor, knee } => {
            let a = denorm_point_geom(*anchor, geom);
            let k = denorm_point_geom(*knee, geom);
            let _ = writeln!(
                out,
                " intent=\"FreeTextCallout\" callout=\"{:.4},{:.4},{:.4},{:.4}\"><contents>{}</contents></{tag}>",
                a.x,
                a.y,
                k.x,
                k.y,
                escape_xml(text),
            );
        }
        AnnotationKind::Note { contents } => write_contents_body(out, tag, contents),
        AnnotationKind::Redact {
            overlay_text: Some(text),
            ..
        } if !text.is_empty() => write_contents_body(out, tag, text),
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
            ..
        } => write_stamp_body(out, tag, label, image_data_url.as_deref()),
        AnnotationKind::Signature {
            image_data_url: Some(url),
        } => {
            let _ = writeln!(out, "><imagedata>{}</imagedata></{tag}>", escape_xml(url));
        }
        _ => out.push_str(" />\n"),
    }
}

/// Exports Vellum annotations to PDFTron/ISO-standard XFDF XML using default Letter page size.
pub fn export_xfdf(annotations: &[Annotation]) -> String {
    export_xfdf_with_page_sizes(annotations, &[])
}

/// Exports Vellum annotations to ISO-standard XFDF XML with PDF bottom-left point coordinates (#516).
pub fn export_xfdf_with_page_sizes(
    annotations: &[Annotation],
    page_sizes: &[(f32, f32)],
) -> String {
    let geoms: Vec<PdfPageGeometry> = page_sizes
        .iter()
        .map(|&(w, h)| PdfPageGeometry::from_size(w, h))
        .collect();
    export_xfdf_with_page_geometry(annotations, &geoms)
}

/// Exports Vellum annotations to XFDF XML honoring per-page `/CropBox` and `/Rotate` (#1029).
pub fn export_xfdf_with_page_geometry(
    annotations: &[Annotation],
    page_geometries: &[PdfPageGeometry],
) -> String {
    let mut out = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
         <xfdf xmlns=\"http://ns.adobe.com/xfdf/\" xml:space=\"preserve\">\n\
         \x20\x20<annots>\n",
    );

    for annot in annotations {
        let geom = page_geometries
            .get(annot.page_index as usize)
            .copied()
            .unwrap_or_else(|| {
                PdfPageGeometry::from_size(DEFAULT_PDF_PAGE_WIDTH, DEFAULT_PDF_PAGE_HEIGHT)
            });
        let tag = annotation_tag(&annot.kind);
        let (x1, y_bottom, x2, y_top) = denorm_rect_geom(annot.rect, geom);
        let _ = write!(
            out,
            "    <{tag} page=\"{}\" name=\"{}\" rect=\"{x1:.4},{y_bottom:.4},{x2:.4},{y_top:.4}\" color=\"{}\" opacity=\"{:.2}\"",
            annot.page_index,
            escape_xml(&annot.id),
            annot.color.to_hex_rgb(),
            annot.color.opacity(),
        );
        if let Some(author) = &annot.author {
            let _ = write!(out, " title=\"{}\"", escape_xml(author));
        }
        if let Some(ts) = annot.created_at.as_deref().filter(|s| !s.trim().is_empty()) {
            let pdf_ts = escape_xml(&format_pdf_date(ts));
            let _ = write!(out, " creationdate=\"{pdf_ts}\" date=\"{pdf_ts}\"");
        }
        if let Some(reply_to) = &annot.in_reply_to {
            let _ = write!(out, " inreplyto=\"{}\"", escape_xml(reply_to));
        }
        if let Some(status) = annot.status {
            let _ = write!(out, " state=\"{}\"", status_to_xfdf(status));
        }
        write_annotation_body(&mut out, tag, annot.color, &annot.kind, geom);
        if let Some(text) = annot.contents.as_deref() {
            add_shape_note(&mut out, tag, text);
        }
    }

    out.push_str("  </annots>\n</xfdf>\n");
    out
}
