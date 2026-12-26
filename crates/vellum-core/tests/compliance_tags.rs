use serde_json::{Value, json};
use vellum_core::{PdfComplianceReport, validate_pdf_compliance};

const CHECKS: [&str; 8] = [
    "PDFA_XMP",
    "PDFA_ID",
    "PDFA_OUTPUT_INTENTS",
    "PDFA_FONT_EMBEDDING",
    "PDFUA_STRUCTURE",
    "PDFUA_MARKED",
    "PDFUA_LANGUAGE",
    "PDFUA_FIGURE_ALT",
];

fn assert_unavailable(report: &PdfComplianceReport) {
    assert_eq!(report.unavailable_checks, CHECKS);
    assert_eq!(
        report,
        &PdfComplianceReport {
            unavailable_checks: CHECKS.into_iter().map(String::from).collect(),
            ..PdfComplianceReport::default()
        }
    );
    assert_eq!(json!(report)["unavailableChecks"], json!(CHECKS));
}

#[test]
fn compliance_nested_dictionaries_keep_mark_info_and_figure_evidence_local() {
    let pdf = br"%PDF-1.7
1 0 obj << /Type /Catalog /Lang (en) /MarkInfo << /Extra <<>> /Marked % note
 true >> /StructTreeRoot 2 0 R >> endobj
2 0 obj << /Type /StructTreeRoot /K [
  << /Alt (First) /Pg 4 0 R /S /Figure >>
  << /S /Figure /K [ << /S /Figure /Alt <4142> >> ] >>
  << /S /Figure /A << /Type /Layout >> /Alt (Third) >>
  << /S /Figure /K << /S /Sect /Alt (Section) >> >>
] >> endobj
%%EOF";
    let report = validate_pdf_compliance(pdf);
    assert!(report.is_marked);
    assert_eq!(report.figure_count, 5);
    assert_eq!(report.figure_missing_alt_count, 2);
    assert!(!report.is_pdfua_compliant);
    assert_eq!(
        report
            .issues
            .iter()
            .filter(|issue| issue.code == "PDFUA_FIGURE_MISSING_ALT")
            .count(),
        1
    );
}

#[test]
fn compliance_ignores_comments_literals_hex_values_and_unrelated_names() {
    let pdf = br"%PDF-1.7
1 0 obj << /Type /Catalog
/MarkInfo << /Marked false /Other << /Marked true >> >>
/Marked true
/Description (Nested (example) with \( /MarkInfo << /Marked true >> \) /S /Figure)
/Keys [ /S /Figure /Alt /MarkInfo << /Marked true >> ]
/Sample <2F53202F466967757265>
% /MarkInfo << /Marked true >> /S /Figure
>> endobj
2 0 obj << /S /Figure /Role /Alt /Keys [ /Alt ] /Text (example /Alt) >> endobj
3 0 obj << /S /FigureCaption /Alt (Caption) >> endobj
4 0 obj << /Role /S /Label /Figure >> endobj
%%EOF";
    let report = validate_pdf_compliance(pdf);
    assert!(!report.is_marked);
    assert_eq!(report.figure_count, 1);
    assert_eq!(report.figure_missing_alt_count, 1);
}

#[test]
fn compliance_uses_raw_byte_limit_per_outer_dictionary_and_discards_partial_results() {
    let prefix =
        "%PDF-1.7\n1 0 obj << /Type /Catalog /MarkInfo << /Marked true >> /Lang (en) >> endobj\n";
    let item = |len: usize| {
        let start = "<< /S /Figure /K << /T (";
        let end = ") >> /Alt (Map) >>";
        let content_len = len - start.len() - end.len();
        let content = "é".repeat(content_len / 2) + &"x".repeat(content_len % 2);
        format!("{start}{content}{end}")
    };
    let exact = item(1_048_576);
    let pdf = format!("{prefix}2 0 obj {exact} endobj\n3 0 obj {exact} endobj\n%%EOF");
    let report = validate_pdf_compliance(pdf.as_bytes());
    assert_eq!(report.figure_count, 2);
    assert_eq!(report.figure_missing_alt_count, 0);
    assert!(report.is_marked);
    assert_eq!(report.unavailable_checks, Vec::<String>::new());

    let longer = format!("{prefix}2 0 obj {} endobj\n%%EOF", item(1_048_577));
    assert_unavailable(&validate_pdf_compliance(longer.as_bytes()));
}

#[test]
fn compliance_counts_arrays_and_dictionaries_from_the_first_dictionary() {
    let pdf = |arrays: usize| {
        format!(
            "%PDF-1.7\n1 0 obj [ << /K {}<< /S /Figure /Alt (One) >>{} >> ] endobj\n%%EOF",
            "[".repeat(arrays),
            "]".repeat(arrays)
        )
    };
    let report = validate_pdf_compliance(pdf(62).as_bytes());
    assert_eq!(report.figure_count, 1);
    assert_eq!(report.figure_missing_alt_count, 0);
    assert_eq!(report.unavailable_checks, Vec::<String>::new());
    assert_unavailable(&validate_pdf_compliance(pdf(63).as_bytes()));
}

#[test]
fn compliance_shared_descriptors_count_each_font_but_not_the_descriptor_twice() {
    for (entry, embedded) in [("/FontFile2 4 0 R", 2), ("", 0)] {
        let pdf = format!(
            "%PDF-1.7
1 0 obj << /Type /Font /Subtype /TrueType /FontDescriptor 3 0 R >> endobj
2 0 obj << /Type /Font /Subtype /TrueType /FontDescriptor 3 0 R >> endobj
3 0 obj << /Type /FontDescriptor {entry} >> endobj
4 0 obj << /Length 4 >> stream
font
endstream endobj
%%EOF"
        );
        let report = validate_pdf_compliance(pdf.as_bytes());
        assert_eq!(report.font_descriptor_count, 2);
        assert_eq!(report.embedded_font_count, embedded);
    }
}

#[test]
fn compliance_normal_reports_keep_the_previous_json_shape() {
    let report = validate_pdf_compliance(b"%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF");
    let value: Value = json!(report);
    assert!(value.get("unavailableChecks").is_none());
    assert_eq!(
        serde_json::from_value::<PdfComplianceReport>(value).expect("legacy report"),
        report
    );
}
