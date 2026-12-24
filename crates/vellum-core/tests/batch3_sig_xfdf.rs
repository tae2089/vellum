use vellum_core::{
    AnnotationKind, import_xfdf_with_page_size, import_xfdf_with_report, verify_pdf_signatures,
};

#[test]
fn detects_signature_with_nested_dicts_and_large_contents() {
    // 16KB hex contents + nested /Reference and /Prop_Build dictionaries (#290)
    let contents_hex = format!("30{}", "AA".repeat(8192));
    let prefix = b"%PDF-1.7\n1 0 obj << /Type /Sig /Reference [ << /Type /SigRef /TransformMethod /DocMDP >> ] /Prop_Build << /App << /Name /Vellum >> >> /ByteRange ";
    let suffix_head = b" /Contents <";
    let suffix_tail = b"> >> endobj\n%%EOF\n";

    let off1 = 0usize;
    let br_placeholder = "[0 0000 00000 0000]";
    let len1 = prefix.len() + br_placeholder.len() + suffix_head.len() - 1;
    let off2 = len1 + 1 + contents_hex.len() + 1;
    let len2 = suffix_tail.len() - 1;
    let real_br = format!("[{off1} {len1:04} {off2:05} {len2:04}]");
    assert_eq!(real_br.len(), br_placeholder.len());

    let mut pdf = Vec::new();
    pdf.extend_from_slice(prefix);
    pdf.extend_from_slice(real_br.as_bytes());
    pdf.extend_from_slice(suffix_head);
    pdf.extend_from_slice(contents_hex.as_bytes());
    pdf.extend_from_slice(suffix_tail);

    let report = verify_pdf_signatures(&pdf);
    assert!(
        report.has_signatures,
        "expected large/nested signature to be detected"
    );
    assert_eq!(report.signatures.len(), 1);
    assert!(report.signatures[0].has_pkcs7_payload);
}

#[test]
fn flags_first_signature_modified_when_second_increment_has_compressed_stream() {
    // Simulated two-signature PDF where the gap between sig1 end and sig2 end
    // contains a /FlateDecode stream (#303).
    let sig1_prefix = b"%PDF-1.7\n1 0 obj << /Type /Sig /ByteRange ";
    let sig1_contents = b"<3003020101>";
    let sig1_mid = b" /Contents <3003020101> >> endobj\n";
    let br1_ph = b"[0 000 000 000]";
    let sig1_len1 = sig1_prefix.len() + br1_ph.len() + b" /Contents ".len();
    let sig1_off2 = sig1_len1 + sig1_contents.len();
    let sig1_len2 = b" >> endobj\n".len();
    let br1 = format!("[0 {sig1_len1:03} {sig1_off2:03} {sig1_len2:03}]");
    assert_eq!(br1.len(), br1_ph.len());

    let mut pdf = Vec::new();
    pdf.extend_from_slice(sig1_prefix);
    pdf.extend_from_slice(br1.as_bytes());
    pdf.extend_from_slice(sig1_mid);

    // Malicious compressed stream update between sig1 and sig2
    pdf.extend_from_slice(
        b"2 0 obj << /Filter /FlateDecode /Length 4 >> stream\nabcd\nendstream endobj\n",
    );

    let sig2_start = pdf.len();
    let sig2_prefix = b"3 0 obj << /Type /Sig /ByteRange ";
    let br2_ph = b"[0 0000 0000 0000]";
    let sig2_len1 = sig2_start + sig2_prefix.len() + br2_ph.len() + b" /Contents ".len();
    let sig2_off2 = sig2_len1 + sig1_contents.len();
    let sig2_len2 = b" >> endobj\n".len();
    let br2 = format!("[0 {sig2_len1:04} {sig2_off2:04} {sig2_len2:04}]");
    pdf.extend_from_slice(sig2_prefix);
    pdf.extend_from_slice(br2.as_bytes());
    pdf.extend_from_slice(b" /Contents <3003020101> >> endobj\n");

    let report = verify_pdf_signatures(&pdf);
    assert_eq!(report.signatures.len(), 2);
    assert_eq!(report.signatures[0].status, "modified_after_signing");
    assert!(!report.all_cryptographically_verified);
}

#[test]
fn xfdf_preserves_attributed_contents_skips_bad_items_and_uses_a4_size() {
    let xml = r##"<xfdf xmlns="http://ns.adobe.com/xfdf/">
      <annots>
        <text page="0" rect="100,741.89,200,761.89" color="#ffee00">
          <contents xml:space="preserve">한글 메모 내용</contents>
        </text>
        <text rect="10,10,50,50"><contents>missing page attr</contents></text>
      </annots>
    </xfdf>"##;

    // A4 height = 841.89 -> y_top = 761.89 -> normalized y = (841.89 - 761.89) / 841.89 = ~0.095 (#299)
    let report = import_xfdf_with_page_size(xml, 595.28, 841.89).expect("xfdf report");
    assert_eq!(report.annotations.len(), 1);
    assert_eq!(report.skipped.len(), 1);
    assert_eq!(report.skipped[0].tag, "text");

    let a = &report.annotations[0];
    assert!((a.rect.y - 0.095).abs() < 0.01, "got y={}", a.rect.y);
    match &a.kind {
        AnnotationKind::Note { contents } => assert_eq!(contents, "한글 메모 내용"),
        other => panic!("expected Note, got {other:?}"),
    }

    // Also verify slightly-overflowing normalized rect stays normalized (#299)
    let overflow_xml =
        r#"<xfdf><annots><square page="0" rect="0.95,0.1,1.2,0.2"/></annots></xfdf>"#;
    let ov = import_xfdf_with_report(overflow_xml).expect("overflow");
    assert_eq!(ov.annotations.len(), 1);
    assert!((ov.annotations[0].rect.x - 0.95).abs() < 0.001);
}
