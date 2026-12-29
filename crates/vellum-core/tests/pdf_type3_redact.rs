use std::fmt::Write as _;

use vellum_core::pdf_type3_redact::{
    PdfRectBox, Type3BatchRedactRequest, Type3PageTarget, redact_type3_pages_batch,
    scrub_pages_tree_resources,
};
use vellum_core::zlib_inflate::zlib_inflate;

fn build_pdf(objs: &[String]) -> Vec<u8> {
    let mut pdf = String::from("%PDF-1.4\n");
    let mut offs = Vec::new();
    for (i, body) in objs.iter().enumerate() {
        offs.push(format!("{:010} 00000 n \n", pdf.len()));
        let _ = write!(pdf, "{} 0 obj\n{body}\nendobj\n", i + 1);
    }
    let xref = pdf.len();
    let _ = write!(pdf, "xref\n0 {}\n0000000000 65535 f \n", objs.len() + 1);
    for o in offs {
        pdf.push_str(&o);
    }
    let _ = write!(
        pdf,
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        objs.len() + 1
    );
    pdf.bytes().collect()
}

fn stream_obj(body: &str, extra: &str) -> String {
    format!(
        "<< {extra}/Length {} >>\nstream\n{body}\nendstream",
        body.len()
    )
}

fn simple_cmap(pairs: &[(u8, u16)]) -> String {
    let mut lines = vec![
        "/CIDInit /ProcSet findresource begin".to_string(),
        "12 dict begin".to_string(),
        "begincmap".to_string(),
        "1 begincodespacerange <00> <FF> endcodespacerange".to_string(),
        format!("{} beginbfchar", pairs.len()),
    ];
    for &(code, uni) in pairs {
        lines.push(format!("<{code:02X}> <{uni:04X}>"));
    }
    lines.extend(
        ["endbfchar", "endcmap", "end end"]
            .into_iter()
            .map(ToString::to_string),
    );
    lines.join("\n")
}

fn decompressed_all(bytes: &[u8]) -> String {
    let raw: String = bytes.iter().map(|&b| char::from(b)).collect();
    let mut out = raw.clone();
    let mut pos = 0usize;
    while let Some(rel) = bytes[pos..].windows(8).position(|w| w == b"\nstream\n") {
        let s = pos + rel + 8;
        if let Some(e_rel) = bytes[s..].windows(10).position(|w| w == b"\nendstream") {
            let chunk = &bytes[s..s + e_rel];
            if let Ok(inf) = zlib_inflate(chunk, 4 * 1024 * 1024) {
                out.push('\n');
                out.extend(inf.into_iter().map(char::from));
            }
            pos = s + e_rel + 10;
        } else {
            break;
        }
    }
    out
}

#[test]
fn multipage_batch_prunes_shared_font_and_materializes_pages_resources() {
    let cmap = simple_cmap(&[(1, 0x004b), (2, 0x0053), (3, 0x004d)]);
    let pdf = build_pdf(&[
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /Resources << /Font << /F1 7 0 R >> >> >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 5 0 R >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 6 0 R >>".to_string(),
        stream_obj("BT /F1 20 Tf 20 100 Td <0102> Tj ET", ""),
        stream_obj("BT /F1 20 Tf 20 100 Td <0103> Tj ET", ""),
        "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 750 750] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /g1 8 0 R /g2 8 0 R /g3 8 0 R >> /Encoding << /Type /Encoding /Differences [1 /g1 /g2 /g3] >> /FirstChar 1 /LastChar 3 /Widths [750 750 750] /ToUnicode 9 0 R >>".to_string(),
        stream_obj("750 0 0 0 750 750 d1 0 0 750 750 re f", ""),
        stream_obj(&cmap, ""),
    ]);
    let req = Type3BatchRedactRequest {
        targets: vec![Type3PageTarget {
            page_index: 0,
            boxes: vec![PdfRectBox {
                left: 34.0,
                bottom: 90.0,
                right: 54.0,
                top: 120.0,
            }],
            page_tokens: vec!["S".to_string()],
        }],
    };
    let out = redact_type3_pages_batch(&pdf, &req).expect("batch ok");
    assert_eq!(out.meta.succeeded.len(), 1);
    assert_eq!(out.meta.fallback_pages, Vec::<usize>::new());
    assert!(out.meta.had_pages_resources);
    assert_eq!(out.meta.affected_pages, vec![0, 1]);
    let all = decompressed_all(&out.pdf_bytes);
    assert!(
        !all.contains("0053"),
        "secret ToUnicode entry must be pruned"
    );
    assert!(
        !all.contains("/g2"),
        "secret CharProcs entry must be pruned"
    );
    assert!(all.contains("004B"));
    assert!(all.contains("004D"));
    assert!(scrub_pages_tree_resources(&out.pdf_bytes).is_none());
}

#[test]
fn mixed_batch_marks_only_unsupported_page_as_fallback() {
    let cmap = simple_cmap(&[(1, 0x004b), (2, 0x0058)]);
    let pdf = build_pdf(&[
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 5 0 R /Resources << /Font << /F1 7 0 R >> >> >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 6 0 R /Resources << /Font << /F1 7 0 R >> >> >>".to_string(),
        stream_obj("BT /F1 20 Tf 20 100 Td <0102> Tj ET", ""),
        stream_obj("BT /F1 20 Tf 20 100 Td <0102> Tj ET", "/Filter /ASCII85Decode "),
        "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 750 750] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /g1 8 0 R /g2 8 0 R >> /Encoding << /Type /Encoding /Differences [1 /g1 /g2] >> /FirstChar 1 /LastChar 2 /Widths [750 750] /ToUnicode 9 0 R >>".to_string(),
        stream_obj("750 0 0 0 750 750 d1 0 0 750 750 re f", ""),
        stream_obj(&cmap, ""),
    ]);
    let req = Type3BatchRedactRequest {
        targets: vec![0, 1]
            .into_iter()
            .map(|page_index| Type3PageTarget {
                page_index,
                boxes: vec![PdfRectBox {
                    left: 34.0,
                    bottom: 90.0,
                    right: 54.0,
                    top: 120.0,
                }],
                page_tokens: vec!["X".to_string()],
            })
            .collect(),
    };
    let out = redact_type3_pages_batch(&pdf, &req).expect("mixed batch ok");
    assert_eq!(out.meta.succeeded.len(), 1);
    assert_eq!(out.meta.succeeded[0].page_index, 0);
    assert_eq!(out.meta.fallback_pages, vec![1]);
    assert_eq!(out.meta.fallback_content_obj_nums, vec![6]);
}

#[test]
fn shared_form_xobject_strips_actual_text_on_redacted_instance_only() {
    let cmap = simple_cmap(&[(1, 0x0041), (2, 0x0053)]);
    let pdf = build_pdf(&[
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 6 0 R >> /XObject << /Fm1 4 0 R >> >> >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 5 0 R >>".to_string(),
        stream_obj("/Span << /ActualText (AS) >> BDC BT /F1 20 Tf 0 0 Td <0102> Tj ET EMC", "/Type /XObject /Subtype /Form /BBox [0 0 60 30] "),
        stream_obj("q 1 0 0 1 20 120 cm /Fm1 Do Q q 1 0 0 1 20 40 cm /Fm1 Do Q", ""),
        "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 750 750] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /g1 7 0 R /g2 7 0 R >> /Encoding << /Type /Encoding /Differences [1 /g1 /g2] >> /FirstChar 1 /LastChar 2 /Widths [750 750] /ToUnicode 8 0 R >>".to_string(),
        stream_obj("750 0 0 0 750 750 d1 0 0 750 750 re f", ""),
        stream_obj(&cmap, ""),
    ]);
    let req = Type3BatchRedactRequest {
        targets: vec![Type3PageTarget {
            page_index: 0,
            boxes: vec![PdfRectBox {
                left: 15.0,
                bottom: 110.0,
                right: 90.0,
                top: 150.0,
            }],
            page_tokens: vec!["AS".to_string()],
        }],
    };
    let out = redact_type3_pages_batch(&pdf, &req).expect("form ok");
    assert_eq!(out.meta.succeeded[0].dropped_in_form_count, 2);
    let all = decompressed_all(&out.pdf_bytes);
    assert_eq!(all.matches("/ActualText").count(), 1);
}

#[test]
fn compact_pdfium_differences_array_preserves_surviving_charprocs() {
    let cmap = simple_cmap(&[(1, 0x004b), (2, 0x0053), (3, 0x004d)]);
    let pdf = build_pdf(&[
        "<</Type/Catalog/Pages 2 0 R>>".to_string(),
        "<</Type/Pages/Kids[3 0 R]/Count 1>>".to_string(),
        "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>".to_string(),
        stream_obj("BT /F1 20 Tf 20 100 Td <010203> Tj ET", ""),
        "<</Type/Font/Subtype/Type3/FontBBox[0 0 750 750]/FontMatrix[0.001 0 0 0.001 0 0]/CharProcs<</g1 6 0 R/g2 6 0 R/g3 6 0 R>>/Encoding<</Type/Encoding/Differences[ 1/g1/g2/g3]>>/FirstChar 1/LastChar 3/Widths[750 750 750]/ToUnicode 7 0 R>>".to_string(),
        stream_obj("750 0 0 0 750 750 d1 0 0 750 750 re f", ""),
        stream_obj(&cmap, ""),
    ]);
    let req = Type3BatchRedactRequest {
        targets: vec![Type3PageTarget {
            page_index: 0,
            boxes: vec![PdfRectBox {
                left: 34.0,
                bottom: 90.0,
                right: 50.0,
                top: 120.0,
            }],
            page_tokens: vec!["S".to_string()],
        }],
    };
    let out = redact_type3_pages_batch(&pdf, &req).expect("compact diffs ok");
    let raw = String::from_utf8_lossy(&out.pdf_bytes);
    assert!(
        raw.contains("/g1"),
        "kept glyph /g1 must survive compact /Differences pruning"
    );
    assert!(
        raw.contains("/g3"),
        "kept glyph /g3 must survive compact /Differences pruning"
    );
    assert!(!raw.contains("/g2"), "redacted glyph /g2 must be pruned");
}
