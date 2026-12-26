use std::fmt::Write as _;

use vellum_core::analyze_pdf_gc;

fn build_pdf_with_dup_and_orphan() -> Vec<u8> {
    let body = "BT /F1 12 Tf 72 720 Td (Rust GC Test) Tj ET";
    let objs = [
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n".to_string(),
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n".to_string(),
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R >>\nendobj\n"
            .to_string(),
        "4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 6 0 R >>\nendobj\n"
            .to_string(),
        format!(
            "5 0 obj\n<< /Length {} >>\nstream\n{body}\nendstream\nendobj\n",
            body.len()
        ),
        format!(
            "6 0 obj\n<< /Length {} >>\nstream\n{body}\nendstream\nendobj\n",
            body.len()
        ),
        "7 0 obj\n<< /Orphan (dead) >>\nendobj\n".to_string(),
    ];
    let mut out = String::from("%PDF-1.4\n");
    let mut offs = vec![0usize];
    for o in &objs {
        offs.push(out.len());
        out.push_str(o);
    }
    let xref = out.len();
    let _ = write!(out, "xref\n0 {}\n0000000000 65535 f \n", offs.len());
    for off in offs.iter().skip(1) {
        let _ = writeln!(out, "{off:010} 00000 n ");
    }
    let _ = write!(
        out,
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        offs.len()
    );
    out.into_bytes()
}

#[test]
fn detects_orphan_objects_and_duplicate_streams() {
    let pdf = build_pdf_with_dup_and_orphan();
    let report = analyze_pdf_gc(&pdf);
    assert_eq!(report.total_objects, 7);
    assert_eq!(report.reachable_objects, 6);
    assert_eq!(report.unreachable_object_numbers, vec![7]);
    assert_eq!(report.duplicate_streams.len(), 1);
    assert_eq!(report.duplicate_streams[0].canonical_obj, 5);
    assert_eq!(report.duplicate_streams[0].duplicate_obj, 6);
    assert_eq!(report.duplicate_streams[0].sha256.len(), 64);
}

#[test]
fn distinguishes_streams_with_identical_bytes_but_different_dicts() {
    let raw = "ABCDEF";
    let pdf = format!(
        "%PDF-1.7\n\
         1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n\
         2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n\
         3 0 obj\n<< /Type /Page /Parent 2 0 R /Resources << /XObject << /Im1 4 0 R /Im2 5 0 R >> >> >>\nendobj\n\
         4 0 obj\n<< /Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length 6 >>\nstream\n{raw}\nendstream\nendobj\n\
         5 0 obj\n<< /Type /XObject /Subtype /Image /Width 6 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 6 >>\nstream\n{raw}\nendstream\nendobj\n\
         trailer\n<< /Size 6 /Root 1 0 R >>\n%%EOF\n"
    );
    let report = analyze_pdf_gc(pdf.as_bytes());
    assert!(
        report.duplicate_streams.is_empty(),
        "different image dicts must not be deduplicated"
    );
}

#[test]
fn reads_xref_stream_root_and_reports_no_unreachable_when_root_missing() {
    let xref_pdf = b"%PDF-1.7\n\
        1 0 obj\n<< /Author (FirstObjNotRoot) >>\nendobj\n\
        2 0 obj\n<< /Type /Catalog /Pages 3 0 R >>\nendobj\n\
        3 0 obj\n<< /Type /Pages /Kids [4 0 R] /Count 1 >>\nendobj\n\
        4 0 obj\n<< /Type /Page /Parent 3 0 R >>\nendobj\n\
        5 0 obj\n<< /Type /XRef /Size 6 /Root 2 0 R /Info 1 0 R /Length 2 >>\nstream\nab\nendstream\nendobj\n\
        %%EOF\n";
    let report = analyze_pdf_gc(xref_pdf);
    assert_eq!(report.total_objects, 5);
    assert_eq!(report.reachable_objects, 4);
    assert_eq!(report.unreachable_object_numbers, vec![5]);

    let no_root_pdf = b"%PDF-1.7\n\
        1 0 obj\n<< /Author (NoTrailerRoot) >>\nendobj\n\
        2 0 obj\n<< /Type /Catalog /Pages 3 0 R >>\nendobj\n\
        3 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n\
        %%EOF\n";
    let safe_report = analyze_pdf_gc(no_root_pdf);
    assert_eq!(safe_report.total_objects, 3);
    assert_eq!(safe_report.reachable_objects, 3);
    assert_eq!(safe_report.unreachable_object_numbers, Vec::<u32>::new());
}

#[test]
fn length_bucketing_skips_unique_streams_and_sorts_duplicates() {
    let dup = "DUPLICATE-STREAM-BODY";
    let uniq_a = "A";
    let uniq_b = "BBBBB";
    let pdf = format!(
        "%PDF-1.7\n\
         1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n\
         2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R 6 0 R 7 0 R] /Count 5 >>\nendobj\n\
         3 0 obj\n<< /Length {} >>\nstream\n{uniq_a}\nendstream\nendobj\n\
         4 0 obj\n<< /Length {} >>\nstream\n{dup}\nendstream\nendobj\n\
         5 0 obj\n<< /Length {} >>\nstream\n{uniq_b}\nendstream\nendobj\n\
         6 0 obj\n<< /Length {} >>\nstream\n{dup}\nendstream\nendobj\n\
         7 0 obj\n<< /Length {} >>\nstream\n{dup}\nendstream\nendobj\n\
         trailer\n<< /Size 8 /Root 1 0 R >>\n%%EOF\n",
        uniq_a.len(),
        dup.len(),
        uniq_b.len(),
        dup.len(),
        dup.len(),
    );
    let report = analyze_pdf_gc(pdf.as_bytes());
    assert_eq!(report.duplicate_streams.len(), 2);
    assert_eq!(report.duplicate_streams[0].canonical_obj, 4);
    assert_eq!(report.duplicate_streams[0].duplicate_obj, 6);
    assert_eq!(report.duplicate_streams[1].canonical_obj, 4);
    assert_eq!(report.duplicate_streams[1].duplicate_obj, 7);
}

fn classic_pdf(objects: &[(u16, &str)], trailer_fields: &str) -> Vec<u8> {
    let size = objects.len() + 1;
    let mut pdf = String::from("%PDF-1.7\n");
    let mut table = format!("xref\n0 {size}\n0000000000 65535 f \n");
    for (idx, (generation, body)) in objects.iter().enumerate() {
        let _ = writeln!(table, "{:010} {generation:05} n ", pdf.len());
        let _ = writeln!(pdf, "{} {generation} obj\n{body}\nendobj", idx + 1);
    }
    let offset = pdf.len();
    let _ = write!(
        pdf,
        "{table}trailer\n<< /Size {size} {trailer_fields} >>\nstartxref\n{offset}\n%%EOF\n"
    );
    pdf.into_bytes()
}

fn stream(body: &str, length: &str, extra: &str) -> String {
    format!("<< /Length {length} {extra} >>\nstream\n{body}\nendstream")
}

const CATALOG: &str = "<< /Type /Catalog /Pages 2 0 R >>";
const PAGES: &str = "<< /Type /Pages /Count 1 /Kids [3 0 R] /MediaBox [0 0 612 792] >>";

#[test]
fn follows_nested_references_but_not_strings_comments_names_or_page_text() {
    let body = "BT /Body 12 Tf (See 9 0 R) Tj ET";
    let content = stream(body, &body.len().to_string(), "");
    let page = r"<< /Type /Page /Parent 2 0 R
        /Annots [<< /Type /Annot /Subtype /Text /Rect [10 20 30 40]
            /Contents (Appendix (draft) \(note\) 7 0 R) >>]
        % Reference in the printed proof: 8 0 R
        /Tag /endobj
        /Resources << /Font << /Body 4 2 R >> >>
        /Contents 5 0 R >>";
    let pdf = classic_pdf(
        &[
            (1, CATALOG),
            (0, PAGES),
            (0, page),
            (2, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"),
            (0, &content),
            (3, "<< /Title <3720302052> /Subject (Proof) >>"),
            (0, "(Old title)"),
            (0, "(Old comment)"),
            (0, "(Old page text)"),
        ],
        "/Root 1 1 R /Info 6 3 R",
    );
    let report = analyze_pdf_gc(&pdf);
    assert_eq!(report.total_objects, 9);
    assert_eq!(report.reachable_objects, 6);
    assert_eq!(report.unreachable_object_numbers, vec![7, 8, 9]);
}

#[test]
fn stream_lengths_preserve_payload_past_printed_keywords() {
    let first = "q % PDF terms: endstream and endobj\nQ\n";
    let second = "q % PDF terms: endstream and endobj\nQ\r";
    assert_eq!(first.len(), second.len());
    let length = first.len().to_string();
    for length_value in [length.as_str(), "4 2 R"] {
        let same = stream(first, length_value, "");
        let other = stream(second, length_value, "");
        let pdf = classic_pdf(
            &[
                (0, CATALOG),
                (0, PAGES),
                (
                    0,
                    "<< /Type /Page /Parent 2 0 R /Contents [5 0 R 6 0 R 7 0 R] >>",
                ),
                (2, &length),
                (0, &same),
                (0, &same),
                (0, &other),
            ],
            "/Root 1 0 R",
        );
        let report = analyze_pdf_gc(&pdf);
        let orphans = if length_value == "4 2 R" {
            vec![]
        } else {
            vec![4]
        };
        assert_eq!(report.unreachable_object_numbers, orphans);
        assert_eq!(report.duplicate_streams.len(), 1);
        assert_eq!(report.duplicate_streams[0].canonical_obj, 5);
        assert_eq!(report.duplicate_streams[0].duplicate_obj, 6);
    }
}

#[test]
fn whitespace_inside_dictionary_strings_is_significant() {
    let first = stream("q Q", "3", "/Label (First proof)");
    let second = stream("q Q", "3", "/Label (First  proof)");
    let pdf = classic_pdf(
        &[
            (0, CATALOG),
            (0, PAGES),
            (0, "<< /Type /Page /Parent 2 0 R /Contents [4 0 R 5 0 R] >>"),
            (0, &first),
            (0, &second),
            (0, "(Old proof)"),
        ],
        "/Root 1 0 R",
    );
    let report = analyze_pdf_gc(&pdf);
    assert_eq!(report.unreachable_object_numbers, vec![6]);
    assert_eq!(report.duplicate_streams, Vec::new());
}

#[test]
fn unresolved_root_suppresses_both_orphan_and_duplicate_suggestions() {
    let content = stream("q Q", "3", "");
    let objects: &[(u16, &str)] = &[
        (2, CATALOG),
        (0, PAGES),
        (0, "<< /Type /Page /Parent 2 0 R /Contents [4 0 R 5 0 R] >>"),
        (0, &content),
        (0, &content),
        (0, "<< /Title (Proof) >>"),
        (0, CATALOG),
    ];
    let known = analyze_pdf_gc(&classic_pdf(objects, "/Root 1 2 R /Info 6 0 R"));
    assert_eq!(known.unreachable_object_numbers, vec![7]);
    assert_eq!(known.duplicate_streams.len(), 1);
    for fields in [
        "/Info 6 0 R",
        "/Root 8 0 R /Info 6 0 R",
        "/Root 1 0 R /Info 6 0 R",
        "/Root 1 2 R /Root 7 0 R /Info 6 0 R",
    ] {
        let report = analyze_pdf_gc(&classic_pdf(objects, fields));
        assert!(report.unreachable_object_numbers.is_empty(), "{fields}");
        assert!(report.duplicate_streams.is_empty(), "{fields}");
    }
}

#[test]
fn resolves_later_lengths_from_classic_offsets_and_requires_exact_stream_bounds() {
    let contents = stream("q Q", "6 1 R", "");
    for (count, certain) in [("3", true), ("2", false), ("20", false)] {
        let pdf = classic_pdf(
            &[
                (0, CATALOG),
                (0, PAGES),
                (0, "<< /Type /Page /Parent 2 0 R /Contents [4 0 R 5 0 R] >>"),
                (0, &contents),
                (0, &contents),
                (1, count),
                (0, "(Old proof)"),
            ],
            "/Ro#6Ft 1 0 R",
        );
        let report = analyze_pdf_gc(&pdf);
        if certain {
            assert_eq!(report.unreachable_object_numbers, vec![7]);
            assert_eq!(report.duplicate_streams.len(), 1);
        } else {
            assert_eq!(report.unreachable_object_numbers, Vec::<u32>::new());
            assert_eq!(report.duplicate_streams, Vec::new());
        }
    }
}
