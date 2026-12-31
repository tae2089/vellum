use crate::annotation::{Annotation, AnnotationKind};

/// Maximum permitted length of an inline base64 image data URL (2 MiB).
pub const MAX_ANNOTATION_IMAGE_DATA_URL_LEN: usize = 2 * 1024 * 1024;

const ALLOWED_PREFIXES: [&str; 3] = [
    "data:image/png;base64,",
    "data:image/jpeg;base64,",
    "data:image/webp;base64,",
];

/// Returns `true` only for size-bounded PNG, JPEG, or WebP base64 `data:` URLs.
///
/// Rejects external URLs (`http:`, `https:`, `//`), relative/same-origin paths,
/// active formats (`image/svg+xml`), and oversized payloads.
#[must_use]
pub fn is_safe_annotation_image_data_url(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_ANNOTATION_IMAGE_DATA_URL_LEN {
        return false;
    }
    let Some(comma_idx) = trimmed.find(',') else {
        return false;
    };
    let header_lower = trimmed[..=comma_idx].to_ascii_lowercase();
    if !ALLOWED_PREFIXES
        .iter()
        .any(|prefix| header_lower == *prefix)
    {
        return false;
    }
    let payload = &trimmed[comma_idx + 1..];
    let mut non_ws = 0usize;
    for byte in payload.bytes() {
        if byte.is_ascii_whitespace() {
            continue;
        }
        if !(byte.is_ascii_alphanumeric() || byte == b'+' || byte == b'/' || byte == b'=') {
            return false;
        }
        non_ws += 1;
    }
    non_ws > 0
}

/// Clears unsafe `image_data_url` fields on `Signature` and `Stamp` annotations.
pub fn sanitize_annotation_image(annotation: &mut Annotation) {
    match &mut annotation.kind {
        AnnotationKind::Signature { image_data_url }
        | AnnotationKind::Stamp { image_data_url, .. } => {
            if let Some(url) = image_data_url.as_deref()
                && !is_safe_annotation_image_data_url(url)
            {
                *image_data_url = None;
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_safe_raster_data_urls_within_limit() {
        assert!(is_safe_annotation_image_data_url(
            "data:image/png;base64,iVBORw0KGgo="
        ));
        assert!(is_safe_annotation_image_data_url(
            "DATA:IMAGE/JPEG;BASE64,/9j/4AAQ"
        ));
        assert!(is_safe_annotation_image_data_url(
            "data:image/webp;base64,UklGRg=="
        ));

        assert!(!is_safe_annotation_image_data_url(
            "https://evil.example/pixel.png"
        ));
        assert!(!is_safe_annotation_image_data_url(
            "http://evil.example/pixel.png"
        ));
        assert!(!is_safe_annotation_image_data_url("/api/logout"));
        assert!(!is_safe_annotation_image_data_url(
            "//evil.example/pixel.png"
        ));
        assert!(!is_safe_annotation_image_data_url(
            "data:image/svg+xml;base64,PHN2Zz4="
        ));
        assert!(!is_safe_annotation_image_data_url("data:image/png;base64,"));
        assert!(!is_safe_annotation_image_data_url(
            "data:image/png;base64,not*base64!"
        ));

        let oversized = format!(
            "data:image/png;base64,{}",
            "A".repeat(MAX_ANNOTATION_IMAGE_DATA_URL_LEN)
        );
        assert!(!is_safe_annotation_image_data_url(&oversized));
    }

    #[test]
    fn strips_unsafe_image_urls_in_store_add_update_and_load_json() {
        use crate::annotation::{AnnotationStore, Color, Rect};

        let make_annot = |id: &str, kind: AnnotationKind| Annotation {
            id: id.to_string(),
            page_index: 0,
            rect: Rect {
                x: 0.1,
                y: 0.2,
                width: 0.3,
                height: 0.1,
            },
            color: Color {
                r: 0,
                g: 0,
                b: 0,
                a: 255,
            },
            author: None,
            created_at: None,
            in_reply_to: None,
            status: None,
            contents: None,
            kind,
        };

        let mut store = AnnotationStore::new();
        store.add(make_annot(
            "sig1",
            AnnotationKind::Signature {
                image_data_url: Some("https://evil.example/track.png".to_string()),
            },
        ));
        assert_eq!(
            store.list()[0].kind,
            AnnotationKind::Signature {
                image_data_url: None
            }
        );

        store.add(make_annot(
            "st1",
            AnnotationKind::Stamp {
                label: "APPROVED".to_string(),
                image_data_url: Some("/same-origin/action".to_string()),
                rotation_deg: None,
            },
        ));
        assert_eq!(
            store.list()[1].kind,
            AnnotationKind::Stamp {
                label: "APPROVED".to_string(),
                image_data_url: None,
                rotation_deg: None,
            }
        );

        let safe_png = "data:image/png;base64,iVBORw0KGgo=";
        assert!(store.update(make_annot(
            "sig1",
            AnnotationKind::Signature {
                image_data_url: Some(safe_png.to_string()),
            },
        )));
        assert_eq!(
            store.list()[0].kind,
            AnnotationKind::Signature {
                image_data_url: Some(safe_png.to_string())
            }
        );

        let json = serde_json::to_string(&vec![make_annot(
            "sig2",
            AnnotationKind::Signature {
                image_data_url: Some("data:image/svg+xml;base64,PHN2Zz4=".to_string()),
            },
        )])
        .expect("serialize");
        store.load_json(&json).expect("load_json");
        assert_eq!(
            store.list()[0].kind,
            AnnotationKind::Signature {
                image_data_url: None
            }
        );
    }
}
