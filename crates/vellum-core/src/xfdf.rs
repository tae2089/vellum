use std::fmt::Write;

use thiserror::Error;

use crate::annotation::{Annotation, AnnotationKind, Point, Rect};
pub use crate::xfdf_import::import_xfdf;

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

/// Exports Vellum annotations to PDFTron/ISO-standard XFDF XML.
pub fn export_xfdf(annotations: &[Annotation]) -> String {
    let mut out = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
         <xfdf xmlns=\"http://ns.adobe.com/xfdf/\" xml:space=\"preserve\">\n\
         \x20\x20<annots>\n",
    );

    for annot in annotations {
        let tag = match &annot.kind {
            AnnotationKind::Highlight { .. } => "highlight",
            AnnotationKind::Underline { .. } => "underline",
            AnnotationKind::StrikeOut { .. } => "strikeout",
            AnnotationKind::Ink { .. } => "ink",
            AnnotationKind::Rectangle { .. } => "square",
            AnnotationKind::FreeText { .. } => "freetext",
            AnnotationKind::Note { .. } => "text",
            AnnotationKind::Redact { .. } => "redact",
            AnnotationKind::Signature { .. } => "stamp",
        };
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

        match &annot.kind {
            AnnotationKind::Highlight { quads }
            | AnnotationKind::Underline { quads }
            | AnnotationKind::StrikeOut { quads } => {
                write_quads(&mut out, quads);
                out.push_str(" />\n");
            }
            AnnotationKind::Rectangle { stroke_width, fill } => {
                let _ = write!(out, " width=\"{stroke_width:.4}\"");
                if let Some(fill_color) = fill {
                    let _ = write!(out, " interior-color=\"{}\"", fill_color.to_hex_rgb());
                }
                out.push_str(" />\n");
            }
            AnnotationKind::Ink {
                strokes,
                stroke_width,
            } => {
                let _ = write!(out, " width=\"{stroke_width:.4}\">");
                write_ink_gestures(&mut out, strokes);
                let _ = writeln!(out, "</{tag}>");
            }
            AnnotationKind::FreeText { text, font_size } => {
                let _ = writeln!(
                    out,
                    " fontsize=\"{font_size:.2}\"><contents>{}</contents></{tag}>",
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
            AnnotationKind::Signature {
                image_data_url: Some(url),
            } => {
                let _ = writeln!(out, "><imagedata>{}</imagedata></{tag}>", escape_xml(url));
            }
            _ => out.push_str(" />\n"),
        }
    }

    out.push_str("  </annots>\n</xfdf>\n");
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::annotation::{AnnotationStore, Color};

    fn sample_rect() -> Rect {
        Rect {
            x: 0.1,
            y: 0.2,
            width: 0.4,
            height: 0.15,
        }
    }

    #[test]
    fn roundtrips_note_and_freetext_korean_xml() {
        let mut store = AnnotationStore::new();
        let rect = sample_rect();
        let yellow = Color {
            r: 255,
            g: 235,
            b: 59,
            a: 128,
        };
        let blue = Color {
            r: 33,
            g: 150,
            b: 243,
            a: 255,
        };

        let mut note = Annotation::new(
            0,
            rect,
            yellow,
            AnnotationKind::Note {
                contents: "한글 주석 & <ok> \"quoted\" 's'".to_string(),
            },
        );
        note.author = Some("작성자 <kim>".to_string());
        store.add(note);
        store.add(Annotation::new(
            0,
            rect,
            blue,
            AnnotationKind::FreeText {
                text: "자유 텍스트".to_string(),
                font_size: 14.0,
            },
        ));

        let imported = import_xfdf(&export_xfdf(store.list())).expect("import xfdf");
        assert_eq!(imported.len(), 2);
        assert_eq!(imported[0].author.as_deref(), Some("작성자 <kim>"));
        assert_eq!(
            imported[0].kind,
            AnnotationKind::Note {
                contents: "한글 주석 & <ok> \"quoted\" 's'".to_string(),
            }
        );
        assert_eq!(
            imported[1].kind,
            AnnotationKind::FreeText {
                text: "자유 텍스트".to_string(),
                font_size: 14.0,
            }
        );
    }

    #[test]
    fn roundtrips_highlight_rect_and_ink() {
        let mut store = AnnotationStore::new();
        let rect = sample_rect();
        let yellow = Color {
            r: 255,
            g: 235,
            b: 59,
            a: 128,
        };
        let blue = Color {
            r: 33,
            g: 150,
            b: 243,
            a: 255,
        };

        store.add(Annotation::new(
            1,
            rect,
            yellow,
            AnnotationKind::Highlight { quads: vec![rect] },
        ));
        store.add(Annotation::new(
            1,
            rect,
            blue,
            AnnotationKind::Rectangle {
                stroke_width: 0.005,
                fill: Some(yellow),
            },
        ));
        store.add(Annotation::new(
            2,
            rect,
            blue,
            AnnotationKind::Ink {
                strokes: vec![vec![Point { x: 0.1, y: 0.2 }, Point { x: 0.3, y: 0.35 }]],
                stroke_width: 0.004,
            },
        ));

        let imported = import_xfdf(&export_xfdf(store.list())).expect("import xfdf");
        assert_eq!(imported.len(), 3);
        let AnnotationKind::Highlight { quads } = &imported[0].kind else {
            panic!("expected highlight");
        };
        assert_eq!(quads.len(), 1);
        assert!((quads[0].x - rect.x).abs() < 1e-4);
        assert!((quads[0].width - rect.width).abs() < 1e-4);
        assert!((quads[0].height - rect.height).abs() < 1e-4);
        assert_eq!(
            imported[1].kind,
            AnnotationKind::Rectangle {
                stroke_width: 0.005,
                fill: Some(Color {
                    r: 255,
                    g: 235,
                    b: 59,
                    a: 255,
                }),
            }
        );
        assert_eq!(
            imported[2].kind,
            AnnotationKind::Ink {
                strokes: vec![vec![Point { x: 0.1, y: 0.2 }, Point { x: 0.3, y: 0.35 }]],
                stroke_width: 0.004,
            }
        );
    }

    #[test]
    fn roundtrips_signature_image_data_url() {
        let mut store = AnnotationStore::new();
        let data_url = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==".to_string();
        store.add(Annotation::new(
            0,
            sample_rect(),
            Color {
                r: 0,
                g: 0,
                b: 0,
                a: 255,
            },
            AnnotationKind::Signature {
                image_data_url: Some(data_url.clone()),
            },
        ));
        let xfdf = export_xfdf(store.list());
        assert!(xfdf.contains("<stamp"));
        assert!(xfdf.contains("<imagedata>data:image/png;base64,"));
        let imported = import_xfdf(&xfdf).expect("import signature");
        assert_eq!(imported.len(), 1);
        assert_eq!(
            imported[0].kind,
            AnnotationKind::Signature {
                image_data_url: Some(data_url),
            }
        );
    }

    #[test]
    fn imports_empty_annots_and_rejects_invalid_xml() {
        let empty_self = r#"<?xml version="1.0"?><xfdf><annots/></xfdf>"#;
        let empty_pair = r#"<?xml version="1.0"?><xfdf><annots></annots></xfdf>"#;
        assert_eq!(import_xfdf(empty_self).expect("empty self").len(), 0);
        assert_eq!(import_xfdf(empty_pair).expect("empty pair").len(), 0);
        assert!(import_xfdf("<notxfdf/>").is_err());
        assert!(import_xfdf(r#"<xfdf><annots><text page="0" /></annots></xfdf>"#).is_err());
        assert!(
            import_xfdf(r#"<xfdf><annots><text page="abc" rect="0,0,1,1" /></annots></xfdf>"#)
                .is_err()
        );
    }
}
