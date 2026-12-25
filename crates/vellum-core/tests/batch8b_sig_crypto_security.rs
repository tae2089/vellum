use p256::ecdsa::{Signature, SigningKey, signature::Signer};
use vellum_core::verify_pdf_signatures;
use vellum_core::x509::{
    evaluate_certificate_chain_at, extract_x509_from_pkcs7, parse_x509_certificate,
};

const OID_COMMON_NAME: &[u8] = &[0x55, 0x04, 0x03];
const OID_BASIC_CONSTRAINTS: &[u8] = &[0x55, 0x1D, 0x13];
const OID_KEY_USAGE: &[u8] = &[0x55, 0x1D, 0x0F];
const OID_EC_PUBLIC_KEY: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01];
const OID_SECP256R1: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07];
const OID_ECDSA_SHA256: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x04, 0x03, 0x02];
const OID_UNKNOWN_SIG_ALG: &[u8] = &[0x2A, 0x03, 0x04, 0x05];

fn encode_len(len: usize, out: &mut Vec<u8>) {
    if len < 128 {
        out.push(u8::try_from(len).expect("len"));
    } else if len <= 0xFF {
        out.push(0x81);
        out.push(u8::try_from(len).expect("len"));
    } else {
        out.push(0x82);
        out.push(u8::try_from(len >> 8).expect("hi"));
        out.push(u8::try_from(len & 0xFF).expect("lo"));
    }
}

fn tlv(tag: u8, value: &[u8]) -> Vec<u8> {
    let mut out = vec![tag];
    encode_len(value.len(), &mut out);
    out.extend_from_slice(value);
    out
}

fn rdn_cn(cn: &str) -> Vec<u8> {
    let mut attr = tlv(0x06, OID_COMMON_NAME);
    attr.extend_from_slice(&tlv(0x0C, cn.as_bytes()));
    tlv(0x30, &tlv(0x31, &tlv(0x30, &attr)))
}

fn p256_spki(sk: &SigningKey) -> Vec<u8> {
    let point = sk.verifying_key().to_encoded_point(false);
    let mut alg = tlv(0x06, OID_EC_PUBLIC_KEY);
    alg.extend_from_slice(&tlv(0x06, OID_SECP256R1));
    let mut bs = vec![0x00];
    bs.extend_from_slice(point.as_bytes());
    let mut inner = tlv(0x30, &alg);
    inner.extend_from_slice(&tlv(0x03, &bs));
    tlv(0x30, &inner)
}

#[allow(clippy::too_many_arguments)]
fn make_ec_cert(
    serial: &[u8],
    issuer: &str,
    subject: &str,
    subject_key: &SigningKey,
    issuer_key: &SigningKey,
    sig_alg_oid: &[u8],
    is_ca: bool,
    path_len: Option<u8>,
    key_usage_byte: Option<u8>,
) -> Vec<u8> {
    let mut alg_id_inner = tlv(0x06, sig_alg_oid);
    let alg_id = tlv(0x30, &alg_id_inner);
    alg_id_inner.clear();

    let mut tbs = tlv(0xA0, &tlv(0x02, &[0x02])); // v3
    tbs.extend_from_slice(&tlv(0x02, serial));
    tbs.extend_from_slice(&alg_id);
    tbs.extend_from_slice(&rdn_cn(issuer));
    let mut validity = tlv(0x17, b"250101000000Z");
    validity.extend_from_slice(&tlv(0x17, b"350101000000Z"));
    tbs.extend_from_slice(&tlv(0x30, &validity));
    tbs.extend_from_slice(&rdn_cn(subject));
    tbs.extend_from_slice(&p256_spki(subject_key));

    let mut exts = Vec::new();
    let mut bc_inner = Vec::new();
    if is_ca {
        bc_inner.extend_from_slice(&tlv(0x01, &[0xFF]));
        if let Some(pl) = path_len {
            bc_inner.extend_from_slice(&tlv(0x02, &[pl]));
        }
    }
    let mut bc_ext = tlv(0x06, OID_BASIC_CONSTRAINTS);
    bc_ext.extend_from_slice(&tlv(0x04, &tlv(0x30, &bc_inner)));
    exts.extend_from_slice(&tlv(0x30, &bc_ext));

    if let Some(ku) = key_usage_byte {
        let mut ku_ext = tlv(0x06, OID_KEY_USAGE);
        ku_ext.extend_from_slice(&tlv(0x04, &tlv(0x03, &[0x00, ku])));
        exts.extend_from_slice(&tlv(0x30, &ku_ext));
    }
    tbs.extend_from_slice(&tlv(0xA3, &tlv(0x30, &exts)));
    let tbs_der = tlv(0x30, &tbs);

    let sig: Signature = issuer_key.sign(&tbs_der);
    let sig_der = sig.to_der();
    let mut sig_bs = vec![0x00];
    sig_bs.extend_from_slice(sig_der.as_bytes());

    let mut cert_inner = tbs_der;
    cert_inner.extend_from_slice(&alg_id);
    cert_inner.extend_from_slice(&tlv(0x03, &sig_bs));
    tlv(0x30, &cert_inner)
}

fn wrap_cms_certs(certs_der: &[Vec<u8>]) -> Vec<u8> {
    let mut bag = Vec::new();
    for cert in certs_der {
        bag.extend_from_slice(cert);
    }
    let mut sd = tlv(0x02, &[0x01]);
    sd.extend_from_slice(&tlv(0x31, &[]));
    sd.extend_from_slice(&tlv(
        0x30,
        &tlv(
            0x06,
            &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x07, 0x01],
        ),
    ));
    sd.extend_from_slice(&tlv(0xA0, &bag));
    sd.extend_from_slice(&tlv(0x31, &[]));
    let mut ci = tlv(
        0x06,
        &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x07, 0x02],
    );
    ci.extend_from_slice(&tlv(0xA0, &tlv(0x30, &sd)));
    tlv(0x30, &ci)
}

fn key_from_seed(seed: u8) -> SigningKey {
    let mut bytes = [0u8; 32];
    bytes[31] = seed;
    SigningKey::from_bytes((&bytes).into()).expect("valid p256 seed")
}

fn eval_cms_chain(certs_der: &[Vec<u8>], trusted_fp: &str) -> String {
    let cms = wrap_cms_certs(certs_der);
    let certs = extract_x509_from_pkcs7(&cms);
    evaluate_certificate_chain_at(
        &certs,
        &[trusted_fp],
        b"%PDF-1.7\n%%EOF",
        &cms,
        Some("261225000000Z"),
    )
    .chain_status
}

#[test]
fn verifies_valid_chain_and_rejects_same_cn_forgery_547() {
    let root_key = key_from_seed(1);
    let attacker_key = key_from_seed(2);
    let leaf_key = key_from_seed(4);

    let root = make_ec_cert(
        &[0x01],
        "Vellum Root CA",
        "Vellum Root CA",
        &root_key,
        &root_key,
        OID_ECDSA_SHA256,
        true,
        Some(0),
        Some(0x06),
    );
    let root_fp = parse_x509_certificate(&root)
        .expect("root")
        .fingerprint_sha256;

    let valid_leaf = make_ec_cert(
        &[0x10],
        "Vellum Root CA",
        "Alice",
        &leaf_key,
        &root_key,
        OID_ECDSA_SHA256,
        false,
        None,
        Some(0x80),
    );
    assert_eq!(
        eval_cms_chain(&[valid_leaf, root.clone()], &root_fp),
        "trusted_ca"
    );

    // Forged leaf with identical issuer CN, signed by attacker key -> must be broken_chain!
    let forged_leaf = make_ec_cert(
        &[0x11],
        "Vellum Root CA",
        "Mallory",
        &leaf_key,
        &attacker_key,
        OID_ECDSA_SHA256,
        false,
        None,
        Some(0x80),
    );
    assert_eq!(
        eval_cms_chain(&[forged_leaf, root], &root_fp),
        "broken_chain"
    );
}

#[test]
fn rejects_path_len_key_usage_and_unknown_alg_547() {
    let root_key = key_from_seed(1);
    let inter_key = key_from_seed(3);
    let leaf_key = key_from_seed(4);

    let root = make_ec_cert(
        &[0x01],
        "Vellum Root CA",
        "Vellum Root CA",
        &root_key,
        &root_key,
        OID_ECDSA_SHA256,
        true,
        Some(0),
        Some(0x06),
    );
    let root_fp = parse_x509_certificate(&root)
        .expect("root")
        .fingerprint_sha256;

    let inter = make_ec_cert(
        &[0x02],
        "Vellum Root CA",
        "Vellum Sub CA",
        &inter_key,
        &root_key,
        OID_ECDSA_SHA256,
        true,
        None,
        Some(0x04),
    );
    let sub_leaf = make_ec_cert(
        &[0x12],
        "Vellum Sub CA",
        "Bob",
        &leaf_key,
        &inter_key,
        OID_ECDSA_SHA256,
        false,
        None,
        Some(0x80),
    );
    assert_eq!(
        eval_cms_chain(&[sub_leaf, inter, root.clone()], &root_fp),
        "broken_chain"
    );

    let no_kcs_root = make_ec_cert(
        &[0x03],
        "NoKCS Root CA",
        "NoKCS Root CA",
        &root_key,
        &root_key,
        OID_ECDSA_SHA256,
        true,
        None,
        Some(0x80),
    );
    let no_kcs_fp = parse_x509_certificate(&no_kcs_root)
        .expect("nokcs")
        .fingerprint_sha256;
    let no_kcs_leaf = make_ec_cert(
        &[0x13],
        "NoKCS Root CA",
        "Carol",
        &leaf_key,
        &root_key,
        OID_ECDSA_SHA256,
        false,
        None,
        Some(0x80),
    );
    assert_eq!(
        eval_cms_chain(&[no_kcs_leaf, no_kcs_root], &no_kcs_fp),
        "broken_chain"
    );

    let unk_leaf = make_ec_cert(
        &[0x14],
        "Vellum Root CA",
        "Dave",
        &leaf_key,
        &root_key,
        OID_UNKNOWN_SIG_ALG,
        false,
        None,
        Some(0x80),
    );
    assert_eq!(eval_cms_chain(&[unk_leaf, root], &root_fp), "broken_chain");
}

fn build_signed_base(contents_raw: &str) -> Vec<u8> {
    let mut pdf = String::from(
        "%PDF-1.7\n\
         1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n\
         2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n\
         3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>\nendobj\n\
         4 0 obj\n<< /Length 4 >>\nstream\nq Q\nendstream\nendobj\n",
    );
    let sig_start = pdf.len();
    let placeholder_br = "[0000000000 0000000000 0000000000 0000000000]";
    let sig_obj = format!(
        "5 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange {placeholder_br} /Contents {contents_raw} >>\nendobj\n"
    );
    let br_offset = sig_start + sig_obj.find(placeholder_br).expect("placeholder br");
    let c_marker = sig_obj.find("/Contents ").expect("contents marker") + "/Contents ".len();
    let c_open = sig_start + c_marker;
    let c_close = c_open + contents_raw.len();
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
    pdf.replace_range(br_offset..br_offset + placeholder_br.len(), &real_br);
    pdf.into_bytes()
}

#[test]
fn rejects_unsigned_data_inside_byterange_contents_gap_548() {
    for bad_gap in [
        "<3003020101>junk",
        "<3003020101><dead>",
        "<300302010Z>",
        "<300302010>",
    ] {
        let pdf = build_signed_base(bad_gap);
        let rep = verify_pdf_signatures(&pdf);
        assert_eq!(rep.signatures.len(), 1, "bad_gap={bad_gap}");
        assert_eq!(
            rep.signatures[0].status, "invalid_contents",
            "bad_gap={bad_gap}"
        );
        assert!(!rep.signatures[0].cryptographically_verified);
        assert!(!rep.all_valid_structure);
    }
}

#[test]
fn blocks_four_incremental_signature_tamper_bypasses_592() {
    let base = build_signed_base("<3003020101>");
    let sig2 = "6 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0000000000 0000000010 0000000020 0000000010] /Contents <3003020102> >>\nendobj\n";

    // 1. Modified /Page carrying LTV key /Certs
    let mut p1 = base.clone();
    p1.extend_from_slice(
        format!(
            "\n3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 9 0 R /Certs [10 0 R] >>\nendobj\n{sig2}\
             xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 11 /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
            p1.len()
        )
        .as_bytes(),
    );
    assert_eq!(
        verify_pdf_signatures(&p1).signatures[0].status,
        "modified_after_signing"
    );

    // 2. Modified /Pages carrying LTV key /Certs
    let mut p2 = base.clone();
    p2.extend_from_slice(
        format!(
            "\n2 0 obj\n<< /Type /Pages /Kids [9 0 R] /Count 1 /Certs [10 0 R] >>\nendobj\n{sig2}\
             xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 11 /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
            p2.len()
        )
        .as_bytes(),
    );
    assert_eq!(
        verify_pdf_signatures(&p2).signatures[0].status,
        "modified_after_signing"
    );

    // 3. Content stream dict with nested /Type /XRef inside sub-dict
    let mut p3 = base.clone();
    p3.extend_from_slice(
        format!(
            "\n4 0 obj\n<< /Length 4 /Fake << /Type /XRef >> >>\nstream\nBTET\nendstream\nendobj\n{sig2}\
             xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
            p3.len()
        )
        .as_bytes(),
    );
    assert_eq!(
        verify_pdf_signatures(&p3).signatures[0].status,
        "modified_after_signing"
    );

    // 4. Hidden object placed between startxref and %%EOF
    let mut p4 = base.clone();
    p4.extend_from_slice(
        format!(
            "\n{sig2}xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n{}\n4 0 obj\n<< /Length 4 >>\nstream\nHACK\nendstream\nendobj\n%%EOF\n",
            p4.len()
        )
        .as_bytes(),
    );
    assert_eq!(
        verify_pdf_signatures(&p4).signatures[0].status,
        "modified_after_signing"
    );
}
