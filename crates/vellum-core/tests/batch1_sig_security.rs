use vellum_core::verify_pdf_signatures;

fn build_pdf_with_unmatched_binary_prefix(blob_size: usize) -> Vec<u8> {
    let mut blob = vec![b'A'; blob_size];
    // Inject many unmatched `<<` and `>>` markers inside binary stream data (#389)
    for chunk in blob.chunks_mut(17) {
        if chunk.len() >= 2 {
            chunk[0] = b'<';
            chunk[1] = b'<';
        }
    }
    let mut out = Vec::new();
    out.extend_from_slice(b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
    out.extend_from_slice(format!("2 0 obj\n<< /Length {} >>\nstream\n", blob.len()).as_bytes());
    out.extend_from_slice(&blob);
    out.extend_from_slice(b"\nendstream\nendobj\n");
    let sig_dict_prefix = b"3 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange ";
    let placeholder_br = b"[0000000000 0000000000 0000000000 0000000000]";
    let mid = b" /Contents <";
    let mut hex = b"3003020101".to_vec();
    hex.resize(64, b'0');
    let suffix = b"> >>\nendobj\n%%EOF\n";
    let br_pos = out.len() + sig_dict_prefix.len();
    out.extend_from_slice(sig_dict_prefix);
    out.extend_from_slice(placeholder_br);
    let contents_open = out.len() + mid.len() - 1;
    out.extend_from_slice(mid);
    out.extend_from_slice(&hex);
    let contents_close = out.len();
    out.extend_from_slice(suffix);
    let br = format!(
        "[{:010} {:010} {:010} {:010}]",
        0,
        contents_open,
        contents_close + 1,
        out.len() - (contents_close + 1)
    );
    out[br_pos..br_pos + placeholder_br.len()].copy_from_slice(br.as_bytes());
    out
}

fn append_increment(base: &[u8], body: &[u8]) -> Vec<u8> {
    let mut out = base.to_vec();
    let prev_len = out.len();
    let br_prefix = b"9 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange ";
    let placeholder = b"[0000000000 0000000000 0000000000 0000000000]";
    let mid = b" /Contents <";
    let mut hex = b"3003020101".to_vec();
    hex.resize(64, b'0');
    let suffix = b"> >>\nendobj\n%%EOF\n";
    out.extend_from_slice(body);
    let br_pos = out.len() + br_prefix.len();
    out.extend_from_slice(br_prefix);
    out.extend_from_slice(placeholder);
    let contents_open = out.len() + mid.len() - 1;
    out.extend_from_slice(mid);
    out.extend_from_slice(&hex);
    let contents_close = out.len();
    out.extend_from_slice(suffix);
    let br = format!(
        "[{:010} {:010} {:010} {:010}]",
        0,
        contents_open,
        contents_close + 1,
        out.len() - (contents_close + 1)
    );
    out[br_pos..br_pos + placeholder.len()].copy_from_slice(br.as_bytes());
    assert!(out.len() > prev_len);
    out
}

#[test]
fn detects_signature_after_1mb_unmatched_binary_stream() {
    let pdf = build_pdf_with_unmatched_binary_prefix(1_048_576);
    let report = verify_pdf_signatures(&pdf);
    assert!(report.has_signatures);
    assert_eq!(report.signatures.len(), 1);
}

#[test]
fn allows_standard_filter_on_second_sig_but_blocks_content_and_field_edits() {
    let base = build_pdf_with_unmatched_binary_prefix(128);
    // #391: Second signature with standard /Filter /Adobe.PPKLite must NOT flag first sig tampered
    let valid_multi = append_increment(
        &base,
        b"10 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Sig /V 9 0 R >>\nendobj\n",
    );
    let r1 = verify_pdf_signatures(&valid_multi);
    assert_eq!(r1.signatures.len(), 2);
    assert_ne!(r1.signatures[0].status, "modified_after_signing");

    // #393: Content stream edit using non-Tj operator (e.g. `'`) + re-sign must stay flagged!
    let tampered_content = append_increment(
        &base,
        b"10 0 obj\n<< /Length 20 >>\nstream\nBT (PAY 999) ' ET\nendstream\nendobj\n",
    );
    let r2 = verify_pdf_signatures(&tampered_content);
    assert_eq!(r2.signatures[0].status, "modified_after_signing");

    // #393: Form field /V edit (non-signature widget) + re-sign must stay flagged!
    let tampered_field = append_increment(
        &base,
        b"10 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Tx /T (Amount) /V (999) >>\nendobj\n",
    );
    let r3 = verify_pdf_signatures(&tampered_field);
    assert_eq!(r3.signatures[0].status, "modified_after_signing");
}
