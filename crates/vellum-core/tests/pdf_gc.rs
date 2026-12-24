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
