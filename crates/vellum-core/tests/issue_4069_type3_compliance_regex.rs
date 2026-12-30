//! Regression tests for `#4069`: PDF compliance structural checks.

use vellum_core::compliance::validate_pdf_compliance;

#[test]
fn compliance_handles_markinfo_suspects_false_xmp_comments_and_flags_not_flate() {
    let xmp = "<!-- pdfaid:part=\"9\" --><x:xmpmeta><rdf:RDF><rdf:Description xmlns:id='http://www.aiim.org/pdfa/ns/id/' id:part='2' id:conformance='B'/></rdf:RDF></x:xmpmeta>";
    let pdf = format!(
        "%PDF-1.4\n\
         1 0 obj\n<< /Type /Catalog /Pages 2 0 R /MarkInfo 5 0 R /Lang (ko-KR) /StructTreeRoot 6 0 R /OutputIntents [<< >>] /Metadata 4 0 R >>\nendobj\n\
         2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n\
         3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>\nendobj\n\
         4 0 obj\n<< /Type /Metadata /Subtype /XML /Flags 4 /Length {} >>\nstream\n{xmp}\nendstream\nendobj\n\
         5 0 obj\n<< /Marked true /Suspects false >>\nendobj\n\
         6 0 obj\n<< /Type /StructTreeRoot /K [] >>\nendobj\n\
         trailer\n<< /Root 1 0 R >>\nstartxref\n0\n%%EOF\n",
        xmp.len()
    );
    let report = validate_pdf_compliance(pdf.as_bytes());
    assert!(
        report.is_marked,
        "should accept /Marked true /Suspects false"
    );
    assert_eq!(report.pdfa_part.as_deref(), Some("2"));
    assert_eq!(report.pdfa_conformance.as_deref(), Some("B"));
}
