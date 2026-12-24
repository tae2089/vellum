use std::fmt::Write;
use std::time::Instant;

use vellum_core::verify_pdf_signatures;

const EXPECTED_MAX_SIGNATURES_PER_DOC: usize = 32;

fn build_signed_pdf(contents_hex: &str, trailing: &str) -> Vec<u8> {
    let prefix = "%PDF-1.7\n1 0 obj << /Type /Sig /ByteRange ";
    let mid = format!(" /Contents <{contents_hex}> >> endobj\n");
    let suffix = "%%EOF";
    let off1 = 0usize;
    let len1 = prefix.len() + 30 + " /Contents ".len();
    let contents_token_len = contents_hex.len() + 2;
    let off2 = len1 + contents_token_len;
    let len2 = " >> endobj\n".len() + suffix.len();
    let br_raw = format!("[{off1} {len1} {off2} {len2}]");
    let padded_br = format!("{br_raw:<30}");
    let mut doc = String::new();
    let _ = write!(doc, "{prefix}{padded_br}{mid}{suffix}{trailing}");
    doc.into_bytes()
}

#[test]
fn verifies_unsigned_unverified_tampered_and_invalid_pdfs() {
    let unsigned = verify_pdf_signatures(b"%PDF-1.7\n%%EOF");
    assert!(!unsigned.has_signatures);
    assert!(!unsigned.all_valid_structure);
    assert!(!unsigned.all_cryptographically_verified);

    let valid_bytes = build_signed_pdf("308006092a864886f70d010702", "");
    let valid = verify_pdf_signatures(&valid_bytes);
    assert!(valid.has_signatures);
    assert!(valid.all_valid_structure);
    assert!(!valid.all_cryptographically_verified);
    assert_eq!(valid.signatures[0].status, "unverified");
    assert!(!valid.signatures[0].cryptographically_verified);
    assert!(valid.signatures[0].digest_sha256.is_some());

    let tampered_bytes = build_signed_pdf("308006092a864886f70d010702", "\n%injected");
    let tampered = verify_pdf_signatures(&tampered_bytes);
    assert!(!tampered.all_valid_structure);
    assert!(!tampered.all_cryptographically_verified);
    assert_eq!(tampered.signatures[0].status, "modified_after_signing");

    let bad_br = verify_pdf_signatures(
        b"%PDF-1.7\n<< /Type /Sig /ByteRange [0 10 12 9999] /Contents <30> >>\n%%EOF",
    );
    assert!(bad_br.has_signatures);
    assert!(!bad_br.all_valid_structure);
    assert_eq!(bad_br.signatures[0].status, "invalid_byte_range");
}

#[test]
fn forged_keyless_signature_and_rewritten_range_stay_unverified() {
    let forged = build_signed_pdf("3000", "");
    let report = verify_pdf_signatures(&forged);
    assert_eq!(report.signatures.len(), 1);
    assert_eq!(report.signatures[0].status, "unverified");
    assert!(!report.signatures[0].cryptographically_verified);
    assert!(!report.all_cryptographically_verified);

    // Even if an attacker modifies content and rewrites ByteRange to cover EOF, it stays unverified.
    let rewritten = build_signed_pdf("3003020100", "");
    let rewritten_report = verify_pdf_signatures(&rewritten);
    assert_eq!(rewritten_report.signatures[0].status, "unverified");
    assert!(!rewritten_report.signatures[0].cryptographically_verified);
}

#[test]
fn ignores_non_sig_byte_range_and_caps_repeated_signatures() {
    let mut fake = Vec::from(b"%PDF-1.7\n".as_slice());
    while fake.len() < 256 * 1024 {
        fake.extend_from_slice(b"/ByteRange [0 10 12 250000]\n");
    }
    let start = Instant::now();
    let report = verify_pdf_signatures(&fake);
    assert!(!report.has_signatures);
    assert!(start.elapsed().as_millis() < 500);

    let mut many_sigs = Vec::from(b"%PDF-1.7\n".as_slice());
    for _ in 0..80 {
        many_sigs.extend_from_slice(b"<< /Type /Sig /ByteRange [0 1 2 1] /Contents <3000> >>\n");
    }
    let capped = verify_pdf_signatures(&many_sigs);
    assert!(capped.signatures.len() <= EXPECTED_MAX_SIGNATURES_PER_DOC);
}
