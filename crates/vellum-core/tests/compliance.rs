use vellum_core::{ComplianceProfile, validate_pdf_compliance};

const COMPLIANT_PDF: &[u8] = br#"%PDF-1.7
1 0 obj << /Type /Catalog /Lang (ko-KR) /MarkInfo << /Marked true >> /StructTreeRoot 2 0 R /OutputIntents [ << /Type /OutputIntent /S /GTS_PDFA1 >> ] /Metadata 3 0 R >> endobj
2 0 obj << /Type /StructTreeRoot /K [ << /S /Figure /Alt (Company logo) >> ] >> endobj
3 0 obj << /Type /Metadata /Subtype /XML >> stream
<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" pdfaid:part="2" pdfaid:conformance="B"/>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>
endstream endobj
4 0 obj << /Type /FontDescriptor /FontName /NotoSansKR /FontFile2 5 0 R >> endobj
%%EOF"#;

#[test]
fn reports_compliant_pdfa_and_pdfua_document() {
    let report = validate_pdf_compliance(COMPLIANT_PDF);
    assert!(report.is_pdfa_compliant, "issues: {:?}", report.issues);
    assert!(report.is_pdfua_compliant, "issues: {:?}", report.issues);
    assert_eq!(report.pdfa_part.as_deref(), Some("2"));
    assert_eq!(report.pdfa_conformance.as_deref(), Some("B"));
    assert!(report.has_xmp_metadata);
    assert!(report.has_output_intents);
    assert_eq!(report.font_descriptor_count, 1);
    assert_eq!(report.embedded_font_count, 1);
    assert!(report.has_struct_tree_root);
    assert!(report.is_marked);
    assert!(report.has_document_lang);
    assert_eq!(report.figure_count, 1);
    assert_eq!(report.figure_missing_alt_count, 0);
    assert_eq!(report.issues, []);
}

#[test]
fn reports_pdfa_and_pdfua_violations_accurately() {
    let pdf = br"%PDF-1.7
1 0 obj << /Type /Catalog /MarkInfo << /Marked false >> >> endobj
2 0 obj << /Type /FontDescriptor /FontName /Helvetica >> endobj
3 0 obj << /S /Figure >> endobj
%%EOF";
    let report = validate_pdf_compliance(pdf);
    assert!(!report.is_pdfa_compliant);
    assert!(!report.is_pdfua_compliant);
    assert_eq!(report.font_descriptor_count, 1);
    assert_eq!(report.embedded_font_count, 0);
    assert_eq!(report.figure_count, 1);
    assert_eq!(report.figure_missing_alt_count, 1);

    let codes: Vec<&str> = report.issues.iter().map(|i| i.code.as_str()).collect();
    assert!(codes.contains(&"PDFA_MISSING_XMP"));
    assert!(codes.contains(&"PDFA_MISSING_ID"));
    assert!(codes.contains(&"PDFA_MISSING_OUTPUT_INTENTS"));
    assert!(codes.contains(&"PDFA_UNEMBEDDED_FONT"));
    assert!(codes.contains(&"PDFUA_MISSING_STRUCT_TREE"));
    assert!(codes.contains(&"PDFUA_NOT_MARKED"));
    assert!(codes.contains(&"PDFUA_MISSING_LANG"));
    assert!(codes.contains(&"PDFUA_FIGURE_MISSING_ALT"));

    assert!(
        report
            .issues
            .iter()
            .any(|i| i.profile == ComplianceProfile::PdfA)
    );
    assert!(
        report
            .issues
            .iter()
            .any(|i| i.profile == ComplianceProfile::PdfUa)
    );
}

#[test]
fn supports_element_style_pdfaid_tags() {
    let pdf = br"%PDF-1.7
<x:xmpmeta><pdfaid:part>3</pdfaid:part><pdfaid:conformance>U</pdfaid:conformance></x:xmpmeta>
1 0 obj << /Type /Catalog /OutputIntents [ << /S /GTS_PDFA1 >> ] /StructTreeRoot 2 0 R /MarkInfo << /Marked true >> /Lang (en-US) >> endobj
%%EOF";
    let report = validate_pdf_compliance(pdf);
    assert!(report.is_pdfa_compliant);
    assert!(report.is_pdfua_compliant);
    assert_eq!(report.pdfa_part.as_deref(), Some("3"));
    assert_eq!(report.pdfa_conformance.as_deref(), Some("U"));
}

#[test]
fn follows_indirect_font_descriptor_once_and_flags_bare_standard_font() {
    let embedded = br"%PDF-1.7
1 0 obj << /Type /Catalog /OutputIntents [ << /S /GTS_PDFA1 >> ] /Metadata 4 0 R >> endobj
2 0 obj << /Type /Font /Subtype /TrueType /BaseFont /NotoSansKR /FontDescriptor 3 0 R >> endobj
3 0 obj << /Type /FontDescriptor /FontName /NotoSansKR /FontFile2 5 0 R >> endobj
4 0 obj << /Type /Metadata /Subtype /XML >> stream
<x:xmpmeta><pdfaid:part>2</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance></x:xmpmeta>
endstream endobj
5 0 obj << /Length 4 >> stream
font
endstream endobj
%%EOF";
    let ok = validate_pdf_compliance(embedded);
    assert_eq!(ok.font_descriptor_count, 1);
    assert_eq!(ok.embedded_font_count, 1);
    assert!(ok.is_pdfa_compliant, "issues: {:?}", ok.issues);

    let unembedded = br"%PDF-1.7
1 0 obj << /Type /Catalog /OutputIntents [ << /S /GTS_PDFA1 >> ] /Metadata 3 0 R >> endobj
2 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
3 0 obj << /Type /Metadata /Subtype /XML >> stream
<x:xmpmeta><pdfaid:part>2</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance></x:xmpmeta>
endstream endobj
%%EOF";
    let bad = validate_pdf_compliance(unembedded);
    assert_eq!(bad.font_descriptor_count, 1);
    assert_eq!(bad.embedded_font_count, 0);
    assert!(!bad.is_pdfa_compliant);
    assert!(bad.issues.iter().any(|i| i.code == "PDFA_UNEMBEDDED_FONT"));
}

#[test]
fn ignores_fake_tokens_inside_large_binary_image_stream() {
    let fake_payload = b" /OutputIntents [ ] /StructTreeRoot 99 0 R /MarkInfo << /Marked true >> /Lang (en) /S /Figure /FontDescriptor 88 0 R ";
    let mut stream = Vec::with_capacity(200_000);
    stream.extend_from_slice(fake_payload);
    stream.resize(200_000, 0x7f);

    let mut pdf = Vec::with_capacity(stream.len() + 512);
    pdf.extend_from_slice(
        format!(
            "%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n2 0 obj << /Type /XObject /Subtype /Image /Length {} >> stream\n",
            stream.len()
        )
        .as_bytes(),
    );
    pdf.extend_from_slice(&stream);
    pdf.extend_from_slice(b"\nendstream\nendobj\n%%EOF");

    let report = validate_pdf_compliance(&pdf);
    assert!(!report.has_output_intents);
    assert!(!report.has_struct_tree_root);
    assert!(!report.is_marked);
    assert!(!report.has_document_lang);
    assert_eq!(report.figure_count, 0);
    assert_eq!(report.font_descriptor_count, 0);
}
