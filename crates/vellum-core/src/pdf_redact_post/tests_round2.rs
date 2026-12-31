//! Round 2 regression tests for `#4068`.

use std::collections::{BTreeMap, BTreeSet};

use super::meta_scrub::scrub_side_copies_in_place;
use super::meta_side_helpers::scrub_marked_content_stream;
use super::stream_filters::decode_pdf_stream;
use super::text_scrub::scrub_redacted_tokens_from_text;
use super::unpack::{
    EncryptionState, PdfObjEntry, parse_top_level_objects, read_trailer_refs_from_bytes,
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

/// Runs the side-copy scrub over objects numbered from 1; `None` marks an object without a stream.
fn side_scrub_warnings(objs: &[(&str, Option<&[u8]>)]) -> Vec<String> {
    let mut entries: BTreeMap<u32, PdfObjEntry> = (1u32..)
        .zip(objs)
        .map(|(obj_num, (dict, stream))| {
            let entry = PdfObjEntry {
                obj_num,
                gen_num: 0,
                dict: (*dict).to_string(),
                stream: stream.map(<[u8]>::to_vec),
            };
            (obj_num, entry)
        })
        .collect();
    let order: Vec<u32> = entries.keys().copied().collect();
    let tokens = ["SecretName".to_string()];
    scrub_side_copies_in_place(&mut entries, &order, 1, 0, &tokens, false).warnings
}

const BINARY: &[u8] = b"\x00\x01\x00\x00)>>]\xff(\x80<<";

#[test]
fn font_and_colour_programs_are_not_reviewed_as_page_content() {
    let warnings = side_scrub_warnings(&[
        ("<< /Type /Catalog >>", None),
        ("<< /Type /FontDescriptor /FontFile2 5 0 R >>", None),
        (
            "<< /Type /Font /Subtype /CIDFontType2 /CIDToGIDMap 6 0 R >>",
            None,
        ),
        (
            "<< /ColorSpace << /C0 [/ICCBased 7 0 R] /C1 [/Indexed [/ICCBased 8 0 R] 1 <00>] >> >>",
            None,
        ),
        ("<< /Length1 13 >>", Some(BINARY)),
        ("<< >>", Some(BINARY)),
        ("<< /N 3 >>", Some(BINARY)),
        ("<< /N 4 /Filter /FlateDecode >>", Some(BINARY)),
        ("[/ICCBased 10 0 R]", None),
        ("<< /N 1 >>", Some(BINARY)),
    ]);
    assert_eq!(warnings, Vec::<String>::new());
}

#[test]
fn unreadable_page_content_still_warns() {
    let page = "<< /Type /Page /Contents 3 0 R >>";
    let warnings = side_scrub_warnings(&[
        ("<< /Type /Catalog >>", None),
        (page, None),
        ("<< >>", Some(BINARY)),
    ]);
    assert_eq!(warnings.len(), 1, "{warnings:?}");
    // A stream that a page also draws is content, whatever else refers to it.
    let shared = side_scrub_warnings(&[
        ("<< /Type /FontDescriptor /FontFile2 3 0 R >>", None),
        (page, None),
        ("<< >>", Some(BINARY)),
    ]);
    assert_eq!(shared.len(), 1, "{shared:?}");
}
