use std::fmt::Write;
use std::time::Instant;

use p256::ecdsa::{Signature as P256Sig, SigningKey as P256SigningKey};
use sha2::{Digest, Sha256};
use signature::Signer;
use vellum_core::signature_verify::{
    IncrementChangeCategory, IncrementPolicyOutcome, MAX_COMPARED_INCREMENT_OBJECTS,
    classify_signature_increment_with_limit, verify_pdf_signatures,
    verify_pdf_signatures_with_limit, verify_pdf_signatures_with_options,
};
use vellum_core::x509::parse_x509_certificate;

const OID_SIGNED_DATA: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x07, 0x02];
const OID_DATA: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x07, 0x01];
const OID_SHA256: &[u8] = &[0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01];
const OID_CONTENT_TYPE: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x09, 0x03];
const OID_MESSAGE_DIGEST: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x09, 0x04];
const OID_EC_PUBLIC_KEY: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01];
const OID_SECP256R1: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07];
const OID_ECDSA_SHA256: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x04, 0x03, 0x02];
const OID_CN: &[u8] = &[0x55, 0x04, 0x03];
const OID_BASIC_CONSTRAINTS: &[u8] = &[0x55, 0x1D, 0x13];
const OID_SUBJECT_KEY_ID: &[u8] = &[0x55, 0x1D, 0x0E];
const OID_KEY_USAGE: &[u8] = &[0x55, 0x1D, 0x0F];

fn der_tlv(tag: u8, body: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(body.len() + 5);
    out.push(tag);
    if body.len() < 128 {
        out.push(u8::try_from(body.len()).expect("len < 128"));
    } else if body.len() <= 0xFF {
        out.push(0x81);
        out.push(u8::try_from(body.len()).expect("len <= 255"));
    } else {
        out.push(0x82);
        out.push(u8::try_from(body.len() >> 8).expect("hi"));
        out.push(u8::try_from(body.len() & 0xFF).expect("lo"));
    }
    out.extend_from_slice(body);
    out
}

fn der_seq(parts: &[Vec<u8>]) -> Vec<u8> {
    let mut body = Vec::new();
    for p in parts {
        body.extend_from_slice(p);
    }
    der_tlv(0x30, &body)
}

fn der_set(parts: &[Vec<u8>]) -> Vec<u8> {
    let mut body = Vec::new();
    for p in parts {
        body.extend_from_slice(p);
    }
    der_tlv(0x31, &body)
}

fn der_oid(oid: &[u8]) -> Vec<u8> {
    der_tlv(0x06, oid)
}

fn der_name_cn(cn: &str) -> Vec<u8> {
    der_seq(&[der_set(&[der_seq(&[
        der_oid(OID_CN),
        der_tlv(0x0C, cn.as_bytes()),
    ])])])
}

fn p256_spki(sk: &P256SigningKey) -> Vec<u8> {
    let point = sk.verifying_key().to_encoded_point(false);
    let mut bs = vec![0x00];
    bs.extend_from_slice(point.as_bytes());
    der_seq(&[
        der_seq(&[der_oid(OID_EC_PUBLIC_KEY), der_oid(OID_SECP256R1)]),
        der_tlv(0x03, &bs),
    ])
}

#[allow(clippy::too_many_arguments)]
fn build_ec_cert(
    serial: &[u8],
    issuer_cn: &str,
    subject_cn: &str,
    subject_key: &P256SigningKey,
    issuer_key: &P256SigningKey,
    is_ca: bool,
    ski: Option<&[u8]>,
) -> Vec<u8> {
    let alg = der_seq(&[der_oid(OID_ECDSA_SHA256)]);
    let validity = der_seq(&[
        der_tlv(0x17, b"240101000000Z"),
        der_tlv(0x17, b"350101000000Z"),
    ]);
    let mut exts = Vec::new();
    let bc_inner = if is_ca {
        der_tlv(0x01, &[0xFF])
    } else {
        Vec::new()
    };
    exts.push(der_seq(&[
        der_oid(OID_BASIC_CONSTRAINTS),
        der_tlv(0x04, &der_seq(&[bc_inner])),
    ]));
    if is_ca {
        exts.push(der_seq(&[
            der_oid(OID_KEY_USAGE),
            der_tlv(0x04, &der_tlv(0x03, &[0x00, 0x06])),
        ]));
    }
    if let Some(key_id) = ski {
        exts.push(der_seq(&[
            der_oid(OID_SUBJECT_KEY_ID),
            der_tlv(0x04, &der_tlv(0x04, key_id)),
        ]));
    }
    let tbs = der_seq(&[
        der_tlv(0xA0, &der_tlv(0x02, &[2])),
        der_tlv(0x02, serial),
        alg.clone(),
        der_name_cn(issuer_cn),
        validity,
        der_name_cn(subject_cn),
        p256_spki(subject_key),
        der_tlv(0xA3, &der_seq(&exts)),
    ]);
    let sig: P256Sig = issuer_key.sign(&tbs);
    let mut sig_bs = vec![0x00];
    sig_bs.extend_from_slice(sig.to_der().as_bytes());
    der_seq(&[tbs, alg, der_tlv(0x03, &sig_bs)])
}

fn build_cms_with_sid(
    certs: &[Vec<u8>],
    sid_tlv: Vec<u8>,
    digest: &[u8],
    signing_key: &P256SigningKey,
) -> Vec<u8> {
    let attr_ct = der_seq(&[der_oid(OID_CONTENT_TYPE), der_set(&[der_oid(OID_DATA)])]);
    let attr_md = der_seq(&[
        der_oid(OID_MESSAGE_DIGEST),
        der_set(&[der_tlv(0x04, digest)]),
    ]);
    let attrs_body = [attr_ct, attr_md].concat();
    let signed_attrs_for_sig = der_tlv(0x31, &attrs_body);
    let signed_attrs_implicit = der_tlv(0xA0, &attrs_body);
    let sig: P256Sig = signing_key.sign(&signed_attrs_for_sig);
    let digest_alg = der_seq(&[der_oid(OID_SHA256)]);
    let sig_alg = der_seq(&[der_oid(OID_ECDSA_SHA256)]);
    let signer_info = der_seq(&[
        der_tlv(0x02, &[if sid_tlv[0] == 0x80 { 3 } else { 1 }]),
        sid_tlv,
        digest_alg.clone(),
        signed_attrs_implicit,
        sig_alg,
        der_tlv(0x04, sig.to_der().as_bytes()),
    ]);
    let bag: Vec<u8> = certs.iter().flat_map(|c| c.iter().copied()).collect();
    let signed_data = der_seq(&[
        der_tlv(0x02, &[if bag.is_empty() { 1 } else { 3 }]),
        der_set(&[digest_alg]),
        der_seq(&[der_oid(OID_DATA)]),
        der_tlv(0xA0, &bag),
        der_set(&[signer_info]),
    ]);
    der_seq(&[der_oid(OID_SIGNED_DATA), der_tlv(0xA0, &signed_data)])
}

fn to_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        let _ = write!(out, "{b:02x}");
    }
    out
}

fn embed_signed_pdf(
    contents_hex_len: usize,
    cms_fn: impl FnOnce(&[u8], &[u8]) -> Vec<u8>,
) -> Vec<u8> {
    let prefix = b"%PDF-1.7\n1 0 obj << /Type /Sig /ByteRange ";
    let mid_head = b" /Contents ";
    let mid_tail = b" >> endobj\n%%EOF";
    let len1 = prefix.len() + 34 + mid_head.len();
    let off2 = len1 + contents_hex_len + 2;
    let br = format!("{:<34}", format!("[0 {len1} {off2} {}]", mid_tail.len()));
    let mut part1 = prefix.to_vec();
    part1.extend_from_slice(br.as_bytes());
    part1.extend_from_slice(mid_head);
    let cms = cms_fn(&part1, mid_tail);
    let mut hex = to_hex(&cms);
    assert!(hex.len() <= contents_hex_len, "cms hex overflow");
    hex.extend(std::iter::repeat_n('0', contents_hex_len - hex.len()));
    let mut pdf = part1;
    pdf.push(b'<');
    pdf.extend_from_slice(hex.as_bytes());
    pdf.push(b'>');
    pdf.extend_from_slice(mid_tail);
    pdf
}

fn signed_base_pdf(contents_hex: &str) -> Vec<u8> {
    let mut pdf = String::from(
        "%PDF-1.7\n\
         1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n\
         2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n\
         3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>\nendobj\n\
         4 0 obj\n<< /Length 4 >>\nstream\nq Q\nendstream\nendobj\n",
    );
    let sig_start = pdf.len();
    let ph = "[0000000000 0000000000 0000000000 0000000000]";
    let sig_obj = format!(
        "5 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange {ph} /Contents <{contents_hex}> >>\nendobj\n"
    );
    let br_off = sig_start + sig_obj.find(ph).expect("ph");
    let c_open = sig_start + sig_obj.find("/Contents <").expect("c") + "/Contents ".len();
    let c_close = c_open + contents_hex.len() + 2;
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
    pdf.replace_range(br_off..br_off + ph.len(), &real_br);
    pdf.into_bytes()
}

fn key(seed: u8) -> P256SigningKey {
    let mut bytes = [0u8; 32];
    bytes[31] = seed;
    P256SigningKey::from_bytes((&bytes).into()).expect("seed")
}

#[test]
fn issue_1275_allowlist_visual_review_and_unclassified_reject() {
    let base = signed_base_pdf("3003020101");

    // 1. LTV/DSS increment is allowed with no visual review required
    let mut ltv_pdf = base.clone();
    let ltv_off = ltv_pdf.len();
    ltv_pdf.extend_from_slice(
        format!(
            "\n6 0 obj\n<< /Length 5 >>\nstream\n0\x03\x02\x01\x01\nendstream\nendobj\n\
             7 0 obj\n<< /Certs [6 0 R] >>\nendobj\n\
             1 0 obj\n<< /Type /Catalog /Pages 2 0 R /DSS 7 0 R >>\nendobj\n\
             xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n{ltv_off}\n%%EOF\n"
        )
        .as_bytes(),
    );
    let r_ltv = verify_pdf_signatures(&ltv_pdf);
    assert_eq!(r_ltv.signatures[0].status, "unverified");
    let cls_ltv = r_ltv.signatures[0]
        .increment_classification
        .as_ref()
        .expect("ltv classification");
    assert_eq!(cls_ltv.outcome, IncrementPolicyOutcome::Allowed);
    assert!(
        cls_ltv
            .categories
            .contains(&IncrementChangeCategory::LtvDss)
    );
    assert!(!cls_ltv.affects_visual);
    assert!(!cls_ltv.requires_review);

    // 2. Subsequent signature with /Page /Annots link keeps multi-sig status AND flags visual review
    let mut page_annot_pdf = base.clone();
    let pa_off = page_annot_pdf.len();
    page_annot_pdf.extend_from_slice(
        format!(
            "\n3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Annots [6 0 R] >>\nendobj\n\
             6 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Sig /V 7 0 R >>\nendobj\n\
             7 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0000000000 0000000010 0000000020 0000000010] /Contents <3003020102> >>\nendobj\n\
             xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n{pa_off}\n%%EOF\n"
        )
        .as_bytes(),
    );
    let r_pa = verify_pdf_signatures(&page_annot_pdf);
    assert_eq!(r_pa.signatures[0].status, "unverified");
    let cls_pa = r_pa.signatures[0]
        .increment_classification
        .as_ref()
        .expect("page annot classification");
    assert_eq!(cls_pa.outcome, IncrementPolicyOutcome::VisualReviewRequired);
    assert!(cls_pa.affects_visual);
    assert!(cls_pa.requires_review);
    assert!(
        cls_pa
            .categories
            .contains(&IncrementChangeCategory::SubsequentSignature)
    );

    // 3. Non-signature form fill widget is classified FormFill + visual review and NOT marked normal
    let mut form_pdf = base.clone();
    let form_off = form_pdf.len();
    form_pdf.extend_from_slice(
        format!(
            "\n6 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Tx /T (Amount) /V (999) >>\nendobj\n\
             7 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0000000000 0000000010 0000000020 0000000010] /Contents <3003020102> >>\nendobj\n\
             xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n{form_off}\n%%EOF\n"
        )
        .as_bytes(),
    );
    let r_form = verify_pdf_signatures(&form_pdf);
    assert_eq!(r_form.signatures[0].status, "modified_after_signing");
    let cls_form = r_form.signatures[0]
        .increment_classification
        .as_ref()
        .expect("form classification");
    assert_eq!(
        cls_form.outcome,
        IncrementPolicyOutcome::VisualReviewRequired
    );
    assert!(
        cls_form
            .categories
            .contains(&IncrementChangeCategory::FormFill)
    );
    assert!(cls_form.affects_visual);
    assert!(cls_form.requires_review);

    // 4. Unclassified content stream change fails closed as Rejected
    let mut bad_pdf = base;
    let bad_off = bad_pdf.len();
    bad_pdf.extend_from_slice(
        format!(
            "\n4 0 obj\n<< /Length 12 >>\nstream\nBT (X) Tj ET\nendstream\nendobj\n\
             7 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0000000000 0000000010 0000000020 0000000010] /Contents <3003020102> >>\nendobj\n\
             xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n{bad_off}\n%%EOF\n"
        )
        .as_bytes(),
    );
    let r_bad = verify_pdf_signatures(&bad_pdf);
    assert_eq!(r_bad.signatures[0].status, "modified_after_signing");
    let cls_bad = r_bad.signatures[0]
        .increment_classification
        .as_ref()
        .expect("bad classification");
    assert_eq!(cls_bad.outcome, IncrementPolicyOutcome::Rejected);
    assert_eq!(
        cls_bad.categories,
        vec![IncrementChangeCategory::Unclassified]
    );
}

#[test]
#[allow(clippy::too_many_lines)]
fn issue_1276_unified_signer_selection_issuer_serial_ski_and_ambiguous() {
    let root_sk = key(1);
    let decoy_sk = key(2);
    let real_sk = key(3);

    let root = build_ec_cert(
        &[0x01],
        "Real Root CA",
        "Real Root CA",
        &root_sk,
        &root_sk,
        true,
        None,
    );
    let root_fp = parse_x509_certificate(&root)
        .expect("root")
        .fingerprint_sha256;
    let decoy = build_ec_cert(
        &[0x07],
        "Decoy CA",
        "Mallory",
        &decoy_sk,
        &decoy_sk,
        false,
        Some(&[0xAA, 0xBB]),
    );
    let real_leaf = build_ec_cert(
        &[0x07],
        "Real Root CA",
        "Alice",
        &real_sk,
        &root_sk,
        false,
        Some(&[0x11, 0x22]),
    );
    let real_leaf_fp = parse_x509_certificate(&real_leaf)
        .expect("leaf")
        .fingerprint_sha256;

    // 1. IssuerAndSerialNumber picks the exact real leaf despite decoy sharing serial [0x07]
    let sid_ias = der_seq(&[der_name_cn("Real Root CA"), der_tlv(0x02, &[0x07])]);
    let pdf_ias = embed_signed_pdf(4096, |p1, p2| {
        let mut h = Sha256::new();
        h.update(p1);
        h.update(p2);
        build_cms_with_sid(
            &[decoy.clone(), root.clone(), real_leaf.clone()],
            sid_ias,
            &h.finalize(),
            &real_sk,
        )
    });
    let rep_ias =
        verify_pdf_signatures_with_options(&pdf_ias, &[root_fp.as_str()], Some("261225000000Z"));
    assert_eq!(rep_ias.signatures[0].status, "valid");
    assert!(rep_ias.signatures[0].cryptographically_verified);
    assert_eq!(rep_ias.signatures[0].chain_status, "trusted_ca");
    assert_eq!(
        rep_ias.signatures[0]
            .certificate
            .as_ref()
            .map(|c| c.fingerprint_sha256.as_str()),
        Some(real_leaf_fp.as_str())
    );

    // 2. SubjectKeyIdentifier selects the exact real leaf
    let sid_ski = der_tlv(0x80, &[0x11, 0x22]);
    let pdf_ski = embed_signed_pdf(4096, |p1, p2| {
        let mut h = Sha256::new();
        h.update(p1);
        h.update(p2);
        build_cms_with_sid(
            &[decoy.clone(), real_leaf.clone(), root.clone()],
            sid_ski,
            &h.finalize(),
            &real_sk,
        )
    });
    let rep_ski =
        verify_pdf_signatures_with_options(&pdf_ski, &[root_fp.as_str()], Some("261225000000Z"));
    assert_eq!(rep_ski.signatures[0].status, "valid");
    assert_eq!(rep_ski.signatures[0].chain_status, "trusted_ca");
    assert_eq!(
        rep_ski.signatures[0]
            .certificate
            .as_ref()
            .map(|c| c.fingerprint_sha256.as_str()),
        Some(real_leaf_fp.as_str())
    );

    // 3. Ambiguous duplicate IssuerAndSerialNumber -> unverifiable, no cert displayed
    let dup_leaf = build_ec_cert(
        &[0x07],
        "Real Root CA",
        "Evil Twin",
        &decoy_sk,
        &root_sk,
        false,
        Some(&[0x99]),
    );
    let sid_dup = der_seq(&[der_name_cn("Real Root CA"), der_tlv(0x02, &[0x07])]);
    let pdf_dup = embed_signed_pdf(4096, |p1, p2| {
        let mut h = Sha256::new();
        h.update(p1);
        h.update(p2);
        build_cms_with_sid(
            &[real_leaf.clone(), dup_leaf],
            sid_dup,
            &h.finalize(),
            &real_sk,
        )
    });
    let rep_dup = verify_pdf_signatures(&pdf_dup);
    assert_eq!(rep_dup.signatures[0].status, "unverifiable");
    assert!(!rep_dup.signatures[0].cryptographically_verified);
    assert!(rep_dup.signatures[0].certificate.is_none());
    assert_eq!(rep_dup.signatures[0].chain_status, "ambiguous_signer");

    // 4. Same serial but wrong issuer -> signer_not_found / unverifiable (never falls back)
    let sid_wrong = der_seq(&[der_name_cn("Real Root CA"), der_tlv(0x02, &[0x07])]);
    let pdf_miss = embed_signed_pdf(4096, |p1, p2| {
        let mut h = Sha256::new();
        h.update(p1);
        h.update(p2);
        build_cms_with_sid(
            std::slice::from_ref(&decoy),
            sid_wrong,
            &h.finalize(),
            &decoy_sk,
        )
    });
    let rep_miss = verify_pdf_signatures(&pdf_miss);
    assert_eq!(rep_miss.signatures[0].status, "unverifiable");
    assert!(!rep_miss.signatures[0].cryptographically_verified);
    assert!(rep_miss.signatures[0].certificate.is_none());
    assert_eq!(rep_miss.signatures[0].chain_status, "signer_not_found");

    // 5. Ambiguous duplicate SKI -> unverifiable
    let dup_ski_leaf = build_ec_cert(
        &[0x08],
        "Real Root CA",
        "DupSKI",
        &decoy_sk,
        &root_sk,
        false,
        Some(&[0x11, 0x22]),
    );
    let pdf_dup_ski = embed_signed_pdf(4096, |p1, p2| {
        let mut h = Sha256::new();
        h.update(p1);
        h.update(p2);
        build_cms_with_sid(
            &[real_leaf, dup_ski_leaf],
            der_tlv(0x80, &[0x11, 0x22]),
            &h.finalize(),
            &real_sk,
        )
    });
    let rep_dup_ski = verify_pdf_signatures(&pdf_dup_ski);
    assert_eq!(rep_dup_ski.signatures[0].status, "unverifiable");
    assert!(rep_dup_ski.signatures[0].certificate.is_none());
    assert_eq!(rep_dup_ski.signatures[0].chain_status, "ambiguous_signer");
    let signer_json = serde_json::json!([
        { "case": "IssuerAndSerial (decoy shares serial)", "status": rep_ias.signatures[0].status, "chainStatus": rep_ias.signatures[0].chain_status, "verified": rep_ias.signatures[0].cryptographically_verified, "certDisplayed": rep_ias.signatures[0].certificate.is_some(), "subjectCn": rep_ias.signatures[0].certificate.as_ref().and_then(|c| c.subject_cn.as_deref()) },
        { "case": "SubjectKeyIdentifier (2.5.29.14)", "status": rep_ski.signatures[0].status, "chainStatus": rep_ski.signatures[0].chain_status, "verified": rep_ski.signatures[0].cryptographically_verified, "certDisplayed": rep_ski.signatures[0].certificate.is_some(), "subjectCn": rep_ski.signatures[0].certificate.as_ref().and_then(|c| c.subject_cn.as_deref()) },
        { "case": "Duplicate IssuerAndSerial (ambiguous)", "status": rep_dup.signatures[0].status, "chainStatus": rep_dup.signatures[0].chain_status, "verified": rep_dup.signatures[0].cryptographically_verified, "certDisplayed": rep_dup.signatures[0].certificate.is_some(), "subjectCn": Option::<&str>::None },
        { "case": "Wrong issuer / same serial (missing)", "status": rep_miss.signatures[0].status, "chainStatus": rep_miss.signatures[0].chain_status, "verified": rep_miss.signatures[0].cryptographically_verified, "certDisplayed": rep_miss.signatures[0].certificate.is_some(), "subjectCn": Option::<&str>::None },
        { "case": "Duplicate SKI (ambiguous)", "status": rep_dup_ski.signatures[0].status, "chainStatus": rep_dup_ski.signatures[0].chain_status, "verified": rep_dup_ski.signatures[0].cryptographically_verified, "certDisplayed": rep_dup_ski.signatures[0].certificate.is_some(), "subjectCn": Option::<&str>::None }
    ]);
    println!("SIGNER_METRICS={signer_json}");
}

fn build_synthetic_prev_and_dss_gap(
    base_objs: usize,
    gap_dss_streams: usize,
) -> (Vec<u8>, Vec<u8>) {
    let mut prev = String::from("%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
    for i in 2..=base_objs {
        let _ = writeln!(prev, "{i} 0 obj\n<< /Type /Info /Pad ({i:08}) >>\nendobj");
    }
    prev.push_str("trailer\n<< /Size 10 /Root 1 0 R >>\n%%EOF\n");
    let mut gap = String::new();
    let dss_id = base_objs + gap_dss_streams + 10;
    let mut refs = String::new();
    for k in 0..gap_dss_streams {
        let obj_id = base_objs + 1 + k;
        let _ = write!(
            gap,
            "{obj_id} 0 obj\n<< /Length 5 >>\nstream\n0\x03\x02\x01\x01\nendstream\nendobj\n"
        );
        let _ = write!(refs, "{obj_id} 0 R ");
    }
    let _ = write!(gap, "{dss_id} 0 obj\n<< /Certs [{refs}] >>\nendobj\n");
    let _ = write!(
        gap,
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /DSS {dss_id} 0 R >>\nendobj\n"
    );
    let _ = write!(
        gap,
        "xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
        dss_id + 1,
        prev.len()
    );
    (prev.into_bytes(), gap.into_bytes())
}

#[test]
fn issue_1278_linear_object_index_scaling_and_cap() {
    let (prev_200, gap_200) = build_synthetic_prev_and_dss_gap(200, 100);
    let (prev_400, gap_400) = build_synthetic_prev_and_dss_gap(400, 200);
    let (prev_800, gap_800) = build_synthetic_prev_and_dss_gap(800, 400);

    let (cls_200, scanned_200, idx_200) =
        classify_signature_increment_with_limit(&prev_200, &gap_200, 2_000);
    let (cls_400, scanned_400, idx_400) =
        classify_signature_increment_with_limit(&prev_400, &gap_400, 2_000);
    let (cls_800, scanned_800, idx_800) =
        classify_signature_increment_with_limit(&prev_800, &gap_800, 2_000);

    assert_eq!(cls_200.outcome, IncrementPolicyOutcome::Allowed);
    assert_eq!(cls_400.outcome, IncrementPolicyOutcome::Allowed);
    assert_eq!(cls_800.outcome, IncrementPolicyOutcome::Allowed);
    assert_eq!(scanned_200, prev_200.len());
    assert_eq!(scanned_400, prev_400.len());
    assert_eq!(scanned_800, prev_800.len());
    assert_eq!(idx_200, 200);
    assert_eq!(idx_400, 400);
    assert_eq!(idx_800, 800);

    assert!(
        scanned_800 * 10 >= scanned_400 * 18 && scanned_800 * 10 <= scanned_400 * 22,
        "expected linear ~2x bytes scanned: {scanned_400} -> {scanned_800}"
    );

    // Cap enforcement: exceeding MAX_COMPARED_INCREMENT_OBJECTS yields Indeterminate / unverifiable
    let (prev_cap, gap_cap) =
        build_synthetic_prev_and_dss_gap(10, MAX_COMPARED_INCREMENT_OBJECTS + 10);
    let (cls_cap, _, _) = classify_signature_increment_with_limit(
        &prev_cap,
        &gap_cap,
        MAX_COMPARED_INCREMENT_OBJECTS,
    );
    assert_eq!(cls_cap.outcome, IncrementPolicyOutcome::Indeterminate);
    assert!(cls_cap.object_limit_exceeded);
    assert!(cls_cap.requires_review);

    let mut full = signed_base_pdf("3003020101");
    let (_, big_gap) = build_synthetic_prev_and_dss_gap(5, MAX_COMPARED_INCREMENT_OBJECTS + 10);
    full.extend_from_slice(&big_gap);
    let rep_cap = verify_pdf_signatures(&full);
    assert_eq!(rep_cap.signatures[0].status, "unverifiable");
    assert!(
        rep_cap.signatures[0]
            .increment_classification
            .as_ref()
            .is_some_and(|c| c.object_limit_exceeded)
    );
}

#[test]
fn issue_1721_candidate_scan_cache_reuse_linear_scaling_and_cap() {
    let build_shared_dict_pdf = |count: usize| -> Vec<u8> {
        let mut pdf = String::from("%PDF-1.7\n<< ");
        for _ in 0..count {
            pdf.push_str("/ByteRange [0 10 12 20] ");
        }
        pdf.push_str(">>\n%%EOF\n");
        pdf.into_bytes()
    };
    let (rep_50, st_50) =
        verify_pdf_signatures_with_limit(&build_shared_dict_pdf(50), &[], None, 256);
    let (rep_100, st_100) =
        verify_pdf_signatures_with_limit(&build_shared_dict_pdf(100), &[], None, 256);
    assert!(!rep_50.has_signatures);
    assert!(!rep_100.has_signatures);
    assert_eq!(st_50.dict_cache_hits, 49);
    assert_eq!(st_100.dict_cache_hits, 99);
    assert_eq!(st_50.candidates_rejected, 50);
    assert_eq!(st_100.candidates_rejected, 100);
    // Single enclosing dict scanned once; doubling rejected candidates inside it does not double bytes scanned
    assert!(
        st_100.dict_bytes_scanned * 10 <= st_50.dict_bytes_scanned * 21,
        "expected O(N) cached scan: {} -> {}",
        st_50.dict_bytes_scanned,
        st_100.dict_bytes_scanned
    );

    let build_distinct_pdf = |count: usize| -> Vec<u8> {
        let mut pdf = String::from("%PDF-1.7\n");
        for _ in 0..count {
            pdf.push_str("<< /Foo /Bar /ByteRange [0 1 2 3] /Baz (pad0123456789) >>\n");
        }
        pdf.push_str("%%EOF\n");
        pdf.into_bytes()
    };
    let t0 = Instant::now();
    let (_, d_64) = verify_pdf_signatures_with_limit(&build_distinct_pdf(64), &[], None, 256);
    let ms_64 = t0.elapsed().as_micros();
    let t1 = Instant::now();
    let (_, d_128) = verify_pdf_signatures_with_limit(&build_distinct_pdf(128), &[], None, 256);
    let ms_128 = t1.elapsed().as_micros();
    assert_eq!(d_64.candidates_inspected, 64);
    assert_eq!(d_128.candidates_inspected, 128);
    assert!(
        d_128.dict_bytes_scanned * 10 >= d_64.dict_bytes_scanned * 18
            && d_128.dict_bytes_scanned * 10 <= d_64.dict_bytes_scanned * 22,
        "expected ~2x dict bytes: {} -> {} (us: {ms_64} -> {ms_128})",
        d_64.dict_bytes_scanned,
        d_128.dict_bytes_scanned
    );

    // Cap enforcement including rejected candidates
    let (rep_cap, st_cap) =
        verify_pdf_signatures_with_limit(&build_distinct_pdf(310), &[], None, 256);
    assert!(rep_cap.scan_limit_exceeded);
    assert_eq!(
        rep_cap.scan_status.as_deref(),
        Some("indeterminate_limit_exceeded")
    );
    assert!(!rep_cap.all_valid_structure);
    assert!(!rep_cap.all_cryptographically_verified);
    assert_eq!(st_cap.candidates_inspected, 256);
    assert!(st_cap.candidate_limit_exceeded);
    println!(
        "CANDIDATE_METRICS={{\"shared50\":{{\"inspected\":{},\"rejected\":{},\"cacheHits\":{},\"dictBytes\":{}}},\"shared100\":{{\"inspected\":{},\"rejected\":{},\"cacheHits\":{},\"dictBytes\":{}}},\"distinct64\":{{\"inspected\":{},\"dictBytes\":{},\"elapsedUs\":{}}},\"distinct128\":{{\"inspected\":{},\"dictBytes\":{},\"elapsedUs\":{}}},\"cap310\":{{\"inspected\":{},\"rejected\":{},\"limitExceeded\":{},\"scanStatus\":\"{}\"}}}}",
        st_50.candidates_inspected,
        st_50.candidates_rejected,
        st_50.dict_cache_hits,
        st_50.dict_bytes_scanned,
        st_100.candidates_inspected,
        st_100.candidates_rejected,
        st_100.dict_cache_hits,
        st_100.dict_bytes_scanned,
        d_64.candidates_inspected,
        d_64.dict_bytes_scanned,
        ms_64,
        d_128.candidates_inspected,
        d_128.dict_bytes_scanned,
        ms_128,
        st_cap.candidates_inspected,
        st_cap.candidates_rejected,
        st_cap.candidate_limit_exceeded,
        rep_cap.scan_status.as_deref().unwrap_or("")
    );
}

#[test]
fn emits_phase93_1_snapshot_json() {
    let base = signed_base_pdf("3003020101");
    let mut ltv = base.clone();
    let ltv_off = ltv.len();
    ltv.extend_from_slice(
        format!(
            "\n6 0 obj\n<< /Length 5 >>\nstream\n0\x03\x02\x01\x01\nendstream\nendobj\n\
             7 0 obj\n<< /Certs [6 0 R] >>\nendobj\n\
             1 0 obj\n<< /Type /Catalog /Pages 2 0 R /DSS 7 0 R >>\nendobj\n\
             xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n{ltv_off}\n%%EOF\n"
        )
        .as_bytes(),
    );
    let r_ltv = verify_pdf_signatures(&ltv);
    let mut pa = base.clone();
    let pa_off = pa.len();
    pa.extend_from_slice(
        format!(
            "\n3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Annots [6 0 R] >>\nendobj\n\
             6 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Sig /V 7 0 R >>\nendobj\n\
             7 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0000000000 0000000010 0000000020 0000000010] /Contents <3003020102> >>\nendobj\n\
             xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n{pa_off}\n%%EOF\n"
        )
        .as_bytes(),
    );
    let r_pa = verify_pdf_signatures(&pa);
    let mut form = base.clone();
    let form_off = form.len();
    form.extend_from_slice(
        format!(
            "\n6 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Tx /T (Amount) /V (999) >>\nendobj\n\
             7 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0000000000 0000000010 0000000020 0000000010] /Contents <3003020102> >>\nendobj\n\
             xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n{form_off}\n%%EOF\n"
        )
        .as_bytes(),
    );
    let r_form = verify_pdf_signatures(&form);
    let mut bad = base;
    let bad_off = bad.len();
    bad.extend_from_slice(
        format!(
            "\n4 0 obj\n<< /Length 12 >>\nstream\nBT (X) Tj ET\nendstream\nendobj\n\
             7 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0000000000 0000000010 0000000020 0000000010] /Contents <3003020102> >>\nendobj\n\
             xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n{bad_off}\n%%EOF\n"
        )
        .as_bytes(),
    );
    let r_bad = verify_pdf_signatures(&bad);
    let (p200, g200) = build_synthetic_prev_and_dss_gap(200, 100);
    let (p400, g400) = build_synthetic_prev_and_dss_gap(400, 200);
    let (p800, g800) = build_synthetic_prev_and_dss_gap(800, 400);
    let t200 = Instant::now();
    let (c200, s200, i200) = classify_signature_increment_with_limit(&p200, &g200, 2_000);
    let u200 = t200.elapsed().as_micros();
    let t400 = Instant::now();
    let (c400, s400, i400) = classify_signature_increment_with_limit(&p400, &g400, 2_000);
    let u400 = t400.elapsed().as_micros();
    let t800 = Instant::now();
    let (c800, s800, i800) = classify_signature_increment_with_limit(&p800, &g800, 2_000);
    let u800 = t800.elapsed().as_micros();
    let (pcap, gcap) = build_synthetic_prev_and_dss_gap(10, MAX_COMPARED_INCREMENT_OBJECTS + 10);
    let (ccap, _, _) =
        classify_signature_increment_with_limit(&pcap, &gcap, MAX_COMPARED_INCREMENT_OBJECTS);
    let json = serde_json::json!({
        "issue1275": [
            { "case": "LTV/DSS increment", "status": r_ltv.signatures[0].status, "classification": r_ltv.signatures[0].increment_classification },
            { "case": "Multi-sig + Page /Annots", "status": r_pa.signatures[0].status, "classification": r_pa.signatures[0].increment_classification },
            { "case": "Form fill (/FT /Tx /V)", "status": r_form.signatures[0].status, "classification": r_form.signatures[0].increment_classification },
            { "case": "Content stream edit", "status": r_bad.signatures[0].status, "classification": r_bad.signatures[0].increment_classification }
        ],
        "issue1278": {
            "capLimit": MAX_COMPARED_INCREMENT_OBJECTS,
            "points": [
                { "baseObjects": 200, "gapStreams": 100, "prevBytesScanned": s200, "indexedObjects": i200, "comparedObjects": c200.compared_objects, "elapsedUs": u200 },
                { "baseObjects": 400, "gapStreams": 200, "prevBytesScanned": s400, "indexedObjects": i400, "comparedObjects": c400.compared_objects, "elapsedUs": u400 },
                { "baseObjects": 800, "gapStreams": 400, "prevBytesScanned": s800, "indexedObjects": i800, "comparedObjects": c800.compared_objects, "elapsedUs": u800 }
            ],
            "capResult": ccap
        }
    });
    println!("INCREMENT_METRICS={json}");
}
