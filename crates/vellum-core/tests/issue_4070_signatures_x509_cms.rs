//! Regression tests for `#4070`: Catalog DSS in nested/`ObjStm`, BMPString CN, BER indefinite length, DER DN self-signed check, and `/Fl` + type-2 xref stream verification.

use vellum_core::signature_verify::classify_signature_increment_with_limit;
use vellum_core::x509::{has_catalog_dss, parse_x509_certificate};

#[allow(clippy::cast_possible_truncation)]
fn der_tlv(tag: u8, body: &[u8]) -> Vec<u8> {
    let mut out = vec![tag];
    if body.len() < 128 {
        out.push(body.len() as u8);
    } else {
        out.push(0x81);
        out.push(body.len() as u8);
    }
    out.extend_from_slice(body);
    out
}

fn rdn_cn_bmp(name: &str) -> Vec<u8> {
    let mut utf16 = Vec::with_capacity(name.len() * 2);
    for u in name.encode_utf16() {
        utf16.extend_from_slice(&u.to_be_bytes());
    }
    let mut attr = der_tlv(0x06, &[0x55, 0x04, 0x03]);
    attr.extend_from_slice(&der_tlv(0x1E, &utf16));
    der_tlv(0x30, &der_tlv(0x31, &der_tlv(0x30, &attr)))
}

fn rdn_with_org(cn: &str, org: &str) -> Vec<u8> {
    let mut cn_attr = der_tlv(0x06, &[0x55, 0x04, 0x03]);
    cn_attr.extend_from_slice(&der_tlv(0x0C, cn.as_bytes()));
    let mut o_attr = der_tlv(0x06, &[0x55, 0x04, 0x0A]);
    o_attr.extend_from_slice(&der_tlv(0x0C, org.as_bytes()));
    let mut seq = der_tlv(0x31, &der_tlv(0x30, &cn_attr));
    seq.extend_from_slice(&der_tlv(0x31, &der_tlv(0x30, &o_attr)));
    der_tlv(0x30, &seq)
}

fn wrap_cert(issuer: &[u8], subject: &[u8]) -> Vec<u8> {
    let mut tbs_body = der_tlv(0x02, &[0x01]);
    tbs_body.extend_from_slice(&der_tlv(0x30, &[]));
    tbs_body.extend_from_slice(issuer);
    let mut val = der_tlv(0x17, b"240101000000Z");
    val.extend_from_slice(&der_tlv(0x17, b"300101000000Z"));
    tbs_body.extend_from_slice(&der_tlv(0x30, &val));
    tbs_body.extend_from_slice(subject);
    let mut cert_body = der_tlv(0x30, &tbs_body);
    cert_body.extend_from_slice(&der_tlv(0x30, &[]));
    cert_body.extend_from_slice(&der_tlv(0x03, &[0x00, 0x01]));
    // Use BER indefinite length on outer SEQUENCE to verify X.690 §8.1.3.6 support.
    let mut out = vec![0x30, 0x80];
    out.extend_from_slice(&cert_body);
    out.extend_from_slice(&[0x00, 0x00]);
    out
}

#[test]
fn parses_bmpstring_cn_ber_indefinite_and_der_self_signed() {
    let issuer = rdn_cn_bmp("홍길동");
    let cert = wrap_cert(&issuer, &issuer);
    let info = parse_x509_certificate(&cert).expect("parse bmpstring ber cert");
    assert_eq!(info.subject_cn.as_deref(), Some("홍길동"));
    assert_eq!(info.issuer_cn.as_deref(), Some("홍길동"));
    assert!(info.self_signed);

    // Same CN but different Organization must NOT be considered self-signed.
    let a = rdn_with_org("Same CN", "Org A");
    let b = rdn_with_org("Same CN", "Org B");
    let cross = wrap_cert(&a, &b);
    let cross_info = parse_x509_certificate(&cross).expect("parse cross-org cert");
    assert!(!cross_info.self_signed);
}

#[test]
#[allow(clippy::cast_possible_truncation)]
fn detects_catalog_dss_past_nested_dict_and_accepts_fl_shorthand_xref() {
    let pdf = b"%PDF-1.4\n\
1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [] >> >> /DSS 5 0 R >>\nendobj\n\
2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n\
3 0 obj\n<< /Type /Page /Parent 2 0 R >>\nendobj\n\
5 0 obj\n<< /Certs [6 0 R] >>\nendobj\n\
xref\n0 6\ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n";
    assert!(has_catalog_dss(pdf));

    let prev = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R >>\nendobj\n4 0 obj\n<< /Type /XRef /Size 5 /Root 1 0 R /W [1 2 1] /Length 0 >>\nstream\n\nendstream\nendobj\n";
    let sig_obj = b"5 0 obj\n<< /Type /Sig /ByteRange [0 1 2 3] /Contents <00> >>\nendobj\n";
    let off = prev.len();
    let xref_off = off + sig_obj.len();
    let row = [1u8, (off >> 8) as u8, (off & 0xff) as u8, 0u8];
    let mut z = vec![0x78u8, 0x01u8, 0x01u8, 4, 0, 0xFB, 0xFF];
    z.extend_from_slice(&row);
    let (mut s1, mut s2) = (1u32, 0u32);
    for &b in &row {
        s1 = (s1 + u32::from(b)) % 65521;
        s2 = (s2 + s1) % 65521;
    }
    z.extend_from_slice(&((s2 << 16) | s1).to_be_bytes());
    let mut gap = sig_obj.to_vec();
    gap.extend_from_slice(
        format!(
            "6 0 obj\n<< /Type /XRef /Size 7 /Index [5 1] /W [1 2 1] /Root 1 0 R /Filter /Fl /Length {} >>\nstream\n",
            z.len()
        )
        .as_bytes(),
    );
    gap.extend_from_slice(&z);
    gap.extend_from_slice(
        format!("\nendstream\nendobj\nstartxref\n{xref_off}\n%%EOF\n").as_bytes(),
    );
    let (cls, _, _) = classify_signature_increment_with_limit(prev, &gap, 64);
    assert_eq!(format!("{:?}", cls.outcome), "Allowed");
}
