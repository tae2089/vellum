use vellum_core::verify_pdf_signatures;

fn build_signed_base(contents_hex: &str) -> Vec<u8> {
    let mut pdf = String::from(
        "%PDF-1.7\n\
         1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n\
         2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n\
         3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>\nendobj\n\
         4 0 obj\n<< /Length 4 >>\nstream\nq Q\nendstream\nendobj\n",
    );
    let sig_start = pdf.len();
    let placeholder_br = "[0000000000 0000000000 0000000000 0000000000]";
    let sig_obj = format!(
        "5 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange {placeholder_br} /Contents <{contents_hex}> >>\nendobj\n"
    );
    let br_offset = sig_start + sig_obj.find(placeholder_br).expect("placeholder ByteRange");
    let c_marker = sig_obj.find("/Contents <").expect("Contents marker");
    let c_open = sig_start + c_marker + "/Contents ".len();
    let c_close = c_open
        + sig_obj[c_marker + "/Contents ".len()..]
            .find('>')
            .expect("Contents close")
        + 1;
    pdf.push_str(&sig_obj);
    pdf.push_str("trailer\n<< /Size 6 /Root 1 0 R >>\n%%EOF\n");
    let total = pdf.len();
    let real_br = format!(
        "[{:010} {:010} {:010} {:010}]",
        0,
        c_open,
        c_close,
        total - c_close
    );
    pdf.replace_range(br_offset..br_offset + placeholder_br.len(), &real_br);
    pdf.into_bytes()
}

#[test]
fn flags_multi_xref_tamper_existing_stream_overwrite_and_ap_widget() {
    let base = build_signed_base("3003020101");

    // 1. Overwriting existing content object 4 with a stream starting with 0x30 (fake DER)
    let mut overwrite = base.clone();
    let inc1 = format!(
        "\n4 0 obj\n<< /Length 3 >>\nstream\n0ab\nendstream\nendobj\n\
         6 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0000000000 0000000010 0000000020 0000000010] /Contents <3003020102> >>\nendobj\n\
         xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
        overwrite.len()
    );
    overwrite.extend_from_slice(inc1.as_bytes());
    let rep1 = verify_pdf_signatures(&overwrite);
    assert_eq!(rep1.signatures[0].status, "modified_after_signing");

    // 2. Signature widget with custom /AP appearance stream that could mask content
    let mut with_ap = base.clone();
    let inc2 = format!(
        "\n6 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Sig /AP << /N 7 0 R >> >>\nendobj\n\
         7 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0000000000 0000000010 0000000020 0000000010] /Contents <3003020102> >>\nendobj\n\
         xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
        with_ap.len()
    );
    with_ap.extend_from_slice(inc2.as_bytes());
    let rep2 = verify_pdf_signatures(&with_ap);
    assert_eq!(rep2.signatures[0].status, "modified_after_signing");

    // 3. Multiple xref/trailer sections between signatures where second section alters content
    let mut multi_xref = base.clone();
    let mid = format!(
        "\n6 0 obj\n<< /DSS << /Certs [7 0 R] >> >>\nendobj\n\
         xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n\
         4 0 obj\n<< /Length 5 >>\nstream\nhacked\nendstream\nendobj\n\
         8 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0000000000 0000000010 0000000020 0000000010] /Contents <3003020102> >>\nendobj\n\
         xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 9 /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
        multi_xref.len(),
        multi_xref.len() + 120
    );
    multi_xref.extend_from_slice(mid.as_bytes());
    let rep3 = verify_pdf_signatures(&multi_xref);
    assert_eq!(rep3.signatures[0].status, "modified_after_signing");
}

#[test]
fn preserves_signature_status_after_trailing_ltv_dss_increment() {
    let mut pdf = build_signed_base("3003020101");
    let dss_inc = format!(
        "\n6 0 obj\n<< /Length 5 >>\nstream\n0\x03\x02\x01\x01\nendstream\nendobj\n\
         7 0 obj\n<< /Certs [6 0 R] >>\nendobj\n\
         1 0 obj\n<< /Type /Catalog /Pages 2 0 R /DSS 7 0 R >>\nendobj\n\
         xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
        pdf.len()
    );
    pdf.extend_from_slice(dss_inc.as_bytes());
    let rep = verify_pdf_signatures(&pdf);
    assert_eq!(rep.signatures.len(), 1);
    assert_ne!(
        rep.signatures[0].status, "modified_after_signing",
        "DSS-only trailing increment must not mark signature modified"
    );
}

#[test]
fn dss_stream_allows_flated_der_and_rejects_malformed_or_trailing_garbage() {
    let append_dss = |filter: &str, payload: &[u8]| {
        let mut pdf = build_signed_base("3003020101");
        let off = pdf.len();
        pdf.extend_from_slice(
            format!(
                "\n6 0 obj\n<< {filter}/Length {} >>\nstream\n",
                payload.len()
            )
            .as_bytes(),
        );
        pdf.extend_from_slice(payload);
        pdf.extend_from_slice(
            format!(
                "\nendstream\nendobj\n\
                 7 0 obj\n<< /Certs [6 0 R] >>\nendobj\n\
                 1 0 obj\n<< /Type /Catalog /Pages 2 0 R /DSS 7 0 R >>\nendobj\n\
                 xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n{off}\n%%EOF\n"
            )
            .as_bytes(),
        );
        verify_pdf_signatures(&pdf).signatures[0].status.clone()
    };

    let flate_valid = [
        0x78, 0x9c, 0x33, 0x60, 0x66, 0x62, 0x64, 0x04, 0x00, 0x01, 0x0a, 0x00, 0x38,
    ];
    let flate_trailing = [
        0x78, 0x9c, 0x33, 0x60, 0x66, 0x62, 0x64, 0xfc, 0x0f, 0x00, 0x02, 0x41, 0x01, 0x37,
    ];
    assert_ne!(
        append_dss("/Filter /FlateDecode ", &flate_valid),
        "modified_after_signing"
    );
    assert_eq!(
        append_dss("/Filter /FlateDecode ", &flate_trailing),
        "modified_after_signing"
    );
    assert_eq!(append_dss("", b"0abcd"), "modified_after_signing");
    assert_eq!(
        append_dss("/Filter /ASCIIHexDecode ", b"3003020101>"),
        "modified_after_signing"
    );
}
