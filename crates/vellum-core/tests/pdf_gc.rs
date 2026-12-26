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
