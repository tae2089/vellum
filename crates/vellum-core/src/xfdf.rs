use std::fmt::Write;

use crate::annotation::{Annotation, AnnotationKind};
use thiserror::Error;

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

/// Exports Vellum annotations to PDFTron/ISO-standard XFDF XML.
pub fn export_xfdf(annotations: &[Annotation]) -> String {
    let mut out = String::from(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve">
  <annots>
"#,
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

        let x1 = annot.rect.x;
        let y1 = annot.rect.y;
        let x2 = annot.rect.x + annot.rect.width;
        let y2 = annot.rect.y + annot.rect.height;
        let color = annot.color.to_hex_rgb();
        let opacity = format!("{:.2}", annot.color.opacity());

        let _ = write!(
            out,
            "    <{tag} page=\"{}\" name=\"{}\" rect=\"{x1:.2},{y1:.2},{x2:.2},{y2:.2}\" color=\"{color}\" opacity=\"{opacity}\"",
            annot.page_index,
            escape_xml(&annot.id),
        );

        if let Some(author) = &annot.author {
            let _ = write!(out, " title=\"{}\"", escape_xml(author));
        }

        match &annot.kind {
            AnnotationKind::Note { contents } | AnnotationKind::FreeText { text: contents, .. } => {
                let _ = writeln!(
                    out,
                    "><contents>{}</contents></{tag}>",
                    escape_xml(contents)
                );
            }
            _ => {
                out.push_str(" />\n");
            }
        }
    }

    out.push_str("  </annots>\n</xfdf>\n");
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::annotation::{AnnotationStore, Color, Rect};

    #[test]
    fn exports_valid_xfdf_and_json_roundtrip() {
        let mut store = AnnotationStore::new();
        let annot = Annotation::new(
            0,
            Rect {
                x: 10.0,
                y: 20.0,
                width: 120.0,
                height: 24.0,
            },
            Color {
                r: 255,
                g: 235,
                b: 59,
                a: 128,
            },
            AnnotationKind::Note {
                contents: "한글 주석 테스트 <ok>".to_string(),
            },
        );
        store.add(annot);

        let xfdf = export_xfdf(store.list());
        assert!(xfdf.contains("<xfdf"));
        assert!(xfdf.contains("<text page=\"0\""));
        assert!(xfdf.contains("한글 주석 테스트 &lt;ok&gt;"));

        let json = store.to_json().expect("json serialize");
        let mut restored = AnnotationStore::new();
        restored.load_json(&json).expect("json deserialize");
        assert_eq!(restored.list().len(), 1);
    }
}
