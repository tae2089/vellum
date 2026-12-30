//! Unit tests for single-pass post-redaction scrub & integrity verification (#3957, #3958, #3959).

use std::fmt::Write as _;

use crate::pdf_type3_redact::pdf_parse::{latin1_to_string, string_to_latin1};
use crate::zlib_deflate::zlib_deflate;

use super::{PostRedactRequest, scrub_and_verify_redacted_pdf, text_scrub};

fn build_classic_pdf(objs: &[String], info_id: usize) -> Vec<u8> {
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
    let info_part = if info_id > 0 {
        format!(" /Info {info_id} 0 R")
    } else {
        String::new()
    };
    let _ = write!(
        pdf,
        "trailer\n<< /Size {} /Root 1 0 R{info_part} >>\nstartxref\n{xref}\n%%EOF\n",
        objs.len() + 1
    );
    string_to_latin1(&pdf)
}

fn build_sample_metadata_pdf() -> Vec<u8> {
    let xmp = "<x:xmpmeta><dc:title>&#xD64D;&#xAE38;&#xB3D9;</dc:title><dc:description>hong@example.com</dc:description><dc:subject>이산화가스 2010</dc:subject></x:xmpmeta>";
    let xmp_comp = zlib_deflate(xmp.as_bytes());
    let parts: Vec<Vec<u8>> = vec![
        b"%PDF-1.4\n".to_vec(),
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Metadata 4 0 R /Outlines 5 0 R >>\nendobj\n"
            .to_vec(),
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n".to_vec(),
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\n".to_vec(),
        [
            format!(
                "4 0 obj\n<< /Type /Metadata /Subtype /XML /Filter /FlateDecode /Length {} >>\nstream\n",
                xmp_comp.len()
            )
            .into_bytes(),
            xmp_comp,
            b"\nendstream\nendobj\n".to_vec(),
        ]
        .concat(),
        b"5 0 obj\n<< /Type /Outlines /First 6 0 R /Last 6 0 R >>\nendobj\n".to_vec(),
        format!(
            "6 0 obj\n<< /Title {} /Parent 5 0 R >>\nendobj\n",
            text_scrub::encode_pdf_unicode_string("홍길동과 이산의 보고서 10")
        )
        .into_bytes(),
        format!(
            "7 0 obj\n<< /Title {} /Author (hong@example.com) /Subject {} >>\nendobj\n",
            text_scrub::encode_pdf_unicode_string("홍길동 이력서"),
            text_scrub::encode_pdf_unicode_string("이산화가스 Sales 2010")
        )
        .into_bytes(),
    ];
    let mut cur = 0usize;
    let mut offs = Vec::new();
    let mut pdf = Vec::new();
    for (i, p) in parts.iter().enumerate() {
        if i > 0 {
            offs.push(format!("{cur:010} 00000 n \n"));
        }
        cur += p.len();
        pdf.extend_from_slice(p);
    }
    let mut tail = format!("xref\n0 8\n0000000000 65535 f \n{}", offs.join(""));
    let _ = write!(
        tail,
        "trailer\n<< /Size 8 /Root 1 0 R /Info 7 0 R >>\nstartxref\n{cur}\n%%EOF\n"
    );
    pdf.extend_from_slice(tail.as_bytes());
    pdf
}

#[test]
fn clears_info_and_xmp_unconditionally_and_warns_on_outlines() {
    let pdf = build_sample_metadata_pdf();
    let req = PostRedactRequest {
        scrub_side_copies: true,
        redacted_tokens: vec!["홍길동".into(), "hong@example.com".into()],
        verify_integrity: true,
        verify_terms: vec!["홍길동".into(), "hong@example.com".into()],
        ..Default::default()
    };
    let out = scrub_and_verify_redacted_pdf(&pdf, &req);
    assert!(out.report.ok);
    assert!(out.report.changed);
    let saved_str = latin1_to_string(&out.pdf_bytes);
    assert!(!saved_str.contains("/Metadata"));
    assert!(!saved_str.contains("hong@example.com"));
    assert!(saved_str.contains(&text_scrub::encode_pdf_unicode_string(
        "홍길동과 이산의 보고서 10"
    )));
    assert!(
        out.report
            .warnings
            .iter()
            .any(|w| w.contains("document /Info"))
    );
    assert!(
        out.report
            .warnings
            .iter()
            .any(|w| w.contains("XMP /Metadata"))
    );
    assert!(
        out.report
            .warnings
            .iter()
            .any(|w| w.contains("bookmarks (/Outlines)"))
    );
    assert!(
        out.report
            .warnings
            .iter()
            .all(|w| !w.contains("홍길동") && !w.contains("hong@example.com"))
    );
    let integrity = out.report.integrity.expect("integrity");
    assert!(
        integrity
            .non_body_leaks
            .iter()
            .all(|l| l.location == "bookmarks (/Outlines)")
    );
    let preserved = scrub_and_verify_redacted_pdf(
        &pdf,
        &PostRedactRequest {
            scrub_side_copies: true,
            preserve_metadata: true,
            redacted_tokens: vec!["홍길동".into()],
            ..Default::default()
        },
    );
    assert!(preserved.report.ok);
    assert!(!preserved.report.changed);
    assert!(
        preserved
            .report
            .warnings
            .iter()
            .any(|w| w.contains("preserved"))
    );
}

#[test]
fn scrubs_tagged_objr_and_parent_tree_for_detached_link() {
    let pdf = build_classic_pdf(
        &[
            "<< /Type /Catalog /Pages 2 0 R /StructTreeRoot 7 0 R >>".into(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Annots [5 0 R] >>".into(),
            "<< /Type /Annot /Subtype /Link /Rect [10 200 180 220] /A << /S /URI /URI (mailto:gildong@example.com) >> /StructParent 1 >>".into(),
            "<< /Type /Annot /Subtype /Link /Rect [10 150 180 170] /A << /S /URI /URI (https://keep.example.org) >> /StructParent 2 >>".into(),
            "<< /Type /OBJR /Obj 4 0 R /Pg 3 0 R >>".into(),
            "<< /Type /StructTreeRoot /K [8 0 R 9 0 R 10 0 R] /ParentTree 11 0 R >>".into(),
            "<< /Type /StructElem /S /Link /P 7 0 R /K [0 << /Type /OBJR /Obj 4 0 R /Pg 3 0 R >>] >>".into(),
            "<< /Type /StructElem /S /Link /P 7 0 R /K [6 0 R 1] >>".into(),
            "<< /Type /StructElem /S /Link /P 7 0 R /K [2 << /Type /OBJR /Obj 5 0 R /Pg 3 0 R >>] >>".into(),
            "<< /Type /ParentTree /Nums [0 10 0 R 1 8 0 R 2 10 0 R] >>".into(),
        ],
        0,
    );
    let req = PostRedactRequest {
        scrub_annots: true,
        prune_unreachable_annots: true,
        verify_integrity: true,
        verify_terms: vec!["gildong@example.com".into(), "mailto:".into()],
        ..Default::default()
    };
    let out = scrub_and_verify_redacted_pdf(&pdf, &req);
    assert!(out.report.ok, "{:?}", out.report.error_message);
    let s = latin1_to_string(&out.pdf_bytes);
    assert!(!s.contains("gildong@example.com"));
    assert!(s.contains("https://keep.example.org"));
    assert!(s.contains("/Nums [ 0 10 0 R 2 10 0 R ]"));
    assert_eq!(
        out.report.integrity.expect("integrity").leaked_terms,
        Vec::<String>::new()
    );
}

#[test]
fn fails_closed_on_corrupt_objstm() {
    let bad = [0x78u8, 0x9c, 0xff, 0xff, 0xff, 0xff];
    let mut pdf = Vec::new();
    pdf.extend_from_slice(b"%PDF-1.5\n");
    pdf.extend_from_slice(
        format!(
            "1 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length {} >>\nstream\n",
            bad.len()
        )
        .as_bytes(),
    );
    pdf.extend_from_slice(&bad);
    pdf.extend_from_slice(b"\nendstream\nendobj\n");
    let xref_off = pdf.len();
    pdf.extend_from_slice(
        format!("2 0 obj\n<< /Type /XRef /Size 3 /Root 3 0 R /W [1 4 2] /Length 0 >>\nstream\n\nendstream\nendobj\nstartxref\n{xref_off}\n%%EOF\n").as_bytes(),
    );
    let out = scrub_and_verify_redacted_pdf(
        &pdf,
        &PostRedactRequest {
            scrub_annots: true,
            redacted_annot_names: vec!["x".into()],
            ..Default::default()
        },
    );
    assert!(!out.report.ok);
    assert_eq!(
        out.report.error_code.as_deref(),
        Some("PAGE_OPERATION_FAILED")
    );
}

#[test]
fn scans_remaining_locations_without_leaking_pii_or_matching_labels() {
    let att_text = b"contact: hong@example.com";
    let pdf = build_classic_pdf(
        &[
            "<< /Type /Catalog /Pages 2 0 R /Outlines 8 0 R /AcroForm << /Fields [6 0 R] >> /Names << /EmbeddedFiles << /Names [(info.txt) 9 0 R] >> >> >>".into(),
            "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Annots [5 0 R 7 0 R] >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Annots [6 0 R] >>".into(),
            format!("<< /Type /Annot /Subtype /Text /Rect [10 10 30 30] /Contents {} >>", text_scrub::encode_pdf_unicode_string("이름 안내")),
            format!("<< /Type /Annot /Subtype /Widget /FT /Tx /T (user) /V {} /Rect [10 40 90 60] >>", text_scrub::encode_pdf_unicode_string("홍길동")),
            "<< /Type /Annot /Subtype /Link /Rect [10 80 90 100] /A << /S /URI /URI (mailto:hong@example.com) >> >>".into(),
            "<< /Type /Outlines /First 11 0 R /Last 11 0 R >>".into(),
            "<< /Type /Filespec /F (info.txt) /EF << /F 10 0 R >> >>".into(),
            format!("<< /Type /EmbeddedFile /Length {} >>\nstream\n{}\nendstream", att_text.len(), latin1_to_string(att_text)),
            format!("<< /Title {} /Parent 8 0 R /Dest [4 0 R /Fit] >>", text_scrub::encode_pdf_unicode_string("홍길동 소개")),
        ],
        0,
    );
    let out = scrub_and_verify_redacted_pdf(
        &pdf,
        &PostRedactRequest {
            scan_remaining_locations: true,
            redacted_tokens: vec!["이름: 홍길동\n이메일: hong@example.com".into()],
            ..Default::default()
        },
    );
    assert!(out.report.ok);
    let kinds: Vec<(&str, Option<u32>)> = out
        .report
        .remaining_locations
        .iter()
        .map(|l| (l.kind.as_str(), l.page_index))
        .collect();
    assert!(kinds.contains(&("link", Some(0))));
    assert!(kinds.contains(&("field", Some(1))));
    assert!(kinds.contains(&("bookmark", Some(1))));
    assert!(kinds.contains(&("attachment", None)));
    assert!(!kinds.iter().any(|(k, _)| *k == "note"));
}

#[test]
fn scrubs_inline_bdc_dp_alt_and_verifies_ligature_cmap_with_font_stack() {
    let stream = "/Span << /Alt (SECRET_ALT) /ActualText (SECRET_ACTUAL) >> BDC /Figure << /E (KEEP_E) >> DP BT (ok) Tj ET EMC";
    let pdf = build_classic_pdf(
        &[
            "<< /Type /Catalog /Pages 2 0 R >>".into(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 4 0 R >>".into(),
            format!(
                "<< /Length {} >>\nstream\n{stream}\nendstream",
                stream.len()
            ),
        ],
        0,
    );
    let out = scrub_and_verify_redacted_pdf(
        &pdf,
        &PostRedactRequest {
            scrub_side_copies: true,
            redacted_tokens: vec!["SECRET_ALT".into(), "SECRET_ACTUAL".into()],
            ..Default::default()
        },
    );
    assert!(out.report.ok);
    assert!(out.report.changed);
    assert_eq!(out.report.scrubbed_alt_count, 2);
    let raw = latin1_to_string(&out.pdf_bytes);
    assert!(!raw.contains("SECRET_ALT"));
    assert!(!raw.contains("SECRET_ACTUAL"));
    assert!(raw.contains("KEEP_E"));

    // verify_cmap codespacerange + multi-char ligature + verify_ops % comment, inline image, q/Q font stack.
    let cmap = concat!(
        "/CIDInit /ProcSet findresource begin\n",
        "1 begincodespacerange <00> <FF> endcodespacerange\n",
        "1 beginbfchar\n<01> <00660069>\nendbfchar\nendcmap"
    );
    let mut dicts = std::collections::BTreeMap::new();
    dicts.insert(
        1u32,
        "<< /Type /Font /Subtype /Type0 /ToUnicode 2 0 R >>".into(),
    );
    dicts.insert(2u32, "<< /Length 120 >>".into());
    let mut streams = std::collections::BTreeMap::new();
    streams.insert(2u32, cmap.as_bytes());
    let registry = super::verify_cmap::build_font_registry(&dicts, &streams);
    let mut font_map = std::collections::BTreeMap::new();
    font_map.insert("/F1".to_string(), 1u32);
    let mut corpus = Vec::new();
    let mut reasons = Vec::new();
    let content =
        "% (COMMENT_ONLY)\nBI /W 1 /H 1 /CS /G /BPC 8 ID x EI\nq /F1 12 Tf q /F9 12 Tf Q <01> Tj Q";
    super::verify_ops::extract_strings_and_ops(
        content,
        &font_map,
        &registry,
        &mut corpus,
        &mut reasons,
    );
    assert!(
        corpus.iter().any(|s| s == "fi"),
        "ligature must decode: {corpus:?}"
    );
    assert!(!corpus.iter().any(|s| s.contains("COMMENT_ONLY")));
}

#[test]
fn unpack_honors_length_over_embedded_endstream_and_newer_objstm() {
    let payload = b"abc endstream xyz";
    let pdf = format!(
        "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n\
         2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n\
         3 0 obj\n<< /Length {} >>\nstream\n{}\nendstream\nendobj\n\
         trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n",
        payload.len(),
        latin1_to_string(payload),
    );
    let objs = super::unpack::parse_top_level_objects(pdf.as_bytes());
    let o3 = objs.iter().find(|o| o.obj_num == 3).expect("obj 3");
    assert_eq!(o3.stream.as_deref(), Some(payload.as_slice()));
}
