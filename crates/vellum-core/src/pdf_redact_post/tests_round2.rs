//! Round 2 regression tests for `#4068`.

use std::collections::BTreeSet;

use super::meta_side_helpers::scrub_marked_content_stream;
use super::stream_filters::decode_pdf_stream;
use super::text_scrub::scrub_redacted_tokens_from_text;
use super::unpack::{
    EncryptionState, parse_top_level_objects, read_trailer_refs_from_bytes,
    unpack_pdf_for_redaction_scrub,
};
use super::verify_integrity::verify_integrity_single_pass;

#[test]
fn handles_unspaced_cjk_predictor_alt_runlength_inline_res_and_prev_trailer() {
    let (scrubbed, matched) =
        scrub_redacted_tokens_from_text("担当者山田太郎の報告", &["山田太郎".into()]);
    assert_eq!(matched, vec!["山田太郎"]);
    assert_eq!(scrubbed, "担当者の報告");
    let rl = [2u8, b'A', b'B', b'C', 254, b'X', 128];
    assert_eq!(
        decode_pdf_stream("<< /Filter /RunLengthDecode >>", &rl, None, 64),
        Some(b"ABCXXX".to_vec())
    );
    let pred_enc = crate::zlib_deflate::zlib_deflate(&[10u8, 5, 3, 20, 1, 2]);
    assert_eq!(
        decode_pdf_stream(
            "<< /Filter /FlateDecode /DecodeParms << /Predictor 2 /Columns 3 /Colors 1 >> >>",
            &pred_enc,
            None,
            64
        ),
        Some(vec![10, 15, 18, 20, 21, 23])
    );
    let mc_raw = b"/Span << /A#6ct (SecretName) >> BDC (ok) Tj EMC";
    let mut mc_png = vec![0u8];
    mc_png.extend_from_slice(mc_raw);
    let mc_dict = format!(
        "<< /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns {} >> >>",
        mc_raw.len()
    );
    let mc_stm = crate::zlib_deflate::zlib_deflate(&mc_png);
    let (_, count, replace_filter) =
        scrub_marked_content_stream(&mc_dict, &mc_stm, &["SecretName".into()], &mut Vec::new())
            .expect("scrubbed");
    assert_eq!(count, 1);
    assert!(replace_filter);
    let mut inc = b"%PDF-1.4\n".to_vec();
    let x1 = inc.len();
    inc.extend_from_slice(
        format!("xref\n0 1\ntrailer\n<< /Root 1 0 R /Info 7 0 R >>\nstartxref\n{x1}\n%%EOF\n")
            .as_bytes(),
    );
    let x2 = inc.len();
    inc.extend_from_slice(
        format!("xref\n0 1\ntrailer\n<< /Root 1 0 R /Prev {x1} >>\nstartxref\n{x2}\n%%EOF\n")
            .as_bytes(),
    );
    assert_eq!(read_trailer_refs_from_bytes(&inc), (1, 7, false));
    let pdf = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>\nendobj\n4 0 obj\n<< /Length 26 >>\nstream\nBT /F1 12 Tf <0041> Tj ET\nendstream\nendobj\n5 0 obj\n<< /Type /Font /Subtype /Type0 /Encoding /Identity-H /DescendantFonts [6 0 R] >>\nendobj\n6 0 obj\n<< /Type /Font /Subtype /CIDFontType0 >>\nendobj\ntrailer\n<< /Root 1 0 R >>\nstartxref\n0\n%%EOF\n";
    let unpacked =
        unpack_pdf_for_redaction_scrub(pdf, parse_top_level_objects(pdf), "t", false).expect("u");
    let report = verify_integrity_single_pass(
        pdf,
        EncryptionState::Unencrypted,
        &unpacked.entries,
        &["nope".into()],
        &BTreeSet::new(),
    );
    assert_eq!(report.status, "unverified");
}
