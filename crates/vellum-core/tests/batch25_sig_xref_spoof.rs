use vellum_core::signature_verify::verify_pdf_signatures;

fn append_sig_obj(buf: &mut Vec<u8>, obj_num: u32, placeholder_hex: &str) -> (usize, usize, usize) {
    let obj_off = buf.len();
    let header = format!(
        "{obj_num} 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange "
    );
    let br_slot = "[0000000000 0000000000 0000000000 0000000000]";
    buf.extend_from_slice(header.as_bytes());
    let br_pos = buf.len();
    buf.extend_from_slice(br_slot.as_bytes());
    buf.extend_from_slice(b" /Contents <");
    let contents_open = buf.len() - 1;
    buf.extend_from_slice(placeholder_hex.as_bytes());
    buf.extend_from_slice(b"> >>\nendobj\n");
    let contents_close = contents_open + 1 + placeholder_hex.len() + 1;
    let _ = obj_off;
    (br_pos, contents_open, contents_close)
}

fn patch_byte_range(buf: &mut [u8], br_pos: usize, contents_open: usize, contents_close: usize) {
    let br_text = format!(
        "[{:010} {:010} {:010} {:010}]",
        0,
        contents_open,
        contents_close,
        buf.len() - contents_close
    );
    buf[br_pos..br_pos + br_text.len()].copy_from_slice(br_text.as_bytes());
}

fn build_signed_base_pdf() -> (Vec<u8>, usize) {
    let mut buf = Vec::new();
    buf.extend_from_slice(b"%PDF-1.4\n");
    let o1 = buf.len();
    buf.extend_from_slice(b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
    let o2 = buf.len();
    buf.extend_from_slice(b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");
    let o3 = buf.len();
    buf.extend_from_slice(
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n",
    );
    let o4 = buf.len();
    let stream = b"BT /F1 12 Tf 72 720 Td (PAY 100) Tj ET";
    buf.extend_from_slice(format!("4 0 obj\n<< /Length {} >>\nstream\n", stream.len()).as_bytes());
    buf.extend_from_slice(stream);
    buf.extend_from_slice(b"\nendstream\nendobj\n");
    let o5 = buf.len();
    let dummy_hex = format!("3080{:0<124}", "");
    let (br_pos, c_open, c_close) = append_sig_obj(&mut buf, 5, &dummy_hex);

    let xref_off = buf.len();
    buf.extend_from_slice(
        format!(
            "xref\n0 6\n0000000000 65535 f \n{o1:010} 00000 n \n{o2:010} 00000 n \n{o3:010} 00000 n \n{o4:010} 00000 n \n{o5:010} 00000 n \ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref_off}\n%%EOF\n"
        )
        .as_bytes(),
    );
    patch_byte_range(&mut buf, br_pos, c_open, c_close);
    (buf, xref_off)
}

#[test]
fn rejects_spoofed_xref_stream_replacing_existing_content_object_642() {
    let (mut buf, prev_xref) = build_signed_base_pdf();
    let fake_stream = b"BT /F1 12 Tf 72 720 Td (PAY 900) Tj ET";
    let spoof_off = buf.len();
    buf.extend_from_slice(
        format!(
            "4 0 obj\n<< /Type /XRef /Size 7 /W [1 2 1] /Root 1 0 R /Length {} >>\nstream\n",
            fake_stream.len()
        )
        .as_bytes(),
    );
    buf.extend_from_slice(fake_stream);
    buf.extend_from_slice(b"\nendstream\nendobj\n");

    let sig2_off = buf.len();
    let dummy_hex = format!("3080{:0<124}", "");
    let (br2_pos, c2_open, c2_close) = append_sig_obj(&mut buf, 6, &dummy_hex);

    let xref2_off = buf.len();
    buf.extend_from_slice(
        format!(
            "xref\n4 1\n{spoof_off:010} 00000 n \n6 1\n{sig2_off:010} 00000 n \ntrailer\n<< /Size 7 /Root 1 0 R /Prev {prev_xref} >>\nstartxref\n{xref2_off}\n%%EOF\n"
        )
        .as_bytes(),
    );
    patch_byte_range(&mut buf, br2_pos, c2_open, c2_close);

    let report = verify_pdf_signatures(&buf);
    assert_eq!(report.signatures.len(), 2);
    assert_eq!(report.signatures[0].status, "modified_after_signing");
}

#[test]
fn accepts_legitimate_new_xref_stream_at_startxref_in_signature_increment_642() {
    let (mut buf, prev_xref) = build_signed_base_pdf();
    let sig2_off = buf.len();
    let dummy_hex = format!("3080{:0<124}", "");
    let (br2_pos, c2_open, c2_close) = append_sig_obj(&mut buf, 6, &dummy_hex);

    let xref_stm_off = buf.len();
    #[allow(clippy::cast_possible_truncation)]
    let xref_bytes = [
        1u8,
        (sig2_off >> 8) as u8,
        (sig2_off & 0xff) as u8,
        0u8,
        1u8,
        (xref_stm_off >> 8) as u8,
        (xref_stm_off & 0xff) as u8,
        0u8,
    ];
    buf.extend_from_slice(
        format!(
            "7 0 obj\n<< /Type /XRef /Size 8 /Index [6 2] /W [1 2 1] /Root 1 0 R /Prev {prev_xref} /Length {} >>\nstream\n",
            xref_bytes.len()
        )
        .as_bytes(),
    );
    buf.extend_from_slice(&xref_bytes);
    buf.extend_from_slice(
        format!("\nendstream\nendobj\nstartxref\n{xref_stm_off}\n%%EOF\n").as_bytes(),
    );
    patch_byte_range(&mut buf, br2_pos, c2_open, c2_close);

    let report = verify_pdf_signatures(&buf);
    assert_eq!(report.signatures.len(), 2);
    assert_eq!(report.signatures[0].status, "unverified");
}
