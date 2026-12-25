use vellum_core::signature_verify::verify_pdf_signatures;
use vellum_core::x509::{
    evaluate_certificate_chain_at, extract_x509_from_pkcs7, has_catalog_dss, has_doc_timestamp,
    order_certificate_chain, parse_x509_certificate,
};

const OID_COMMON_NAME: &[u8] = &[0x55, 0x04, 0x03];
const OID_BASIC_CONSTRAINTS: &[u8] = &[0x55, 0x1D, 0x13];
const OID_KEY_USAGE: &[u8] = &[0x55, 0x1D, 0x0F];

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
    let set = tlv(0x31, &tlv(0x30, &attr));
    tlv(0x30, &set)
}

fn make_cert(
    serial: &[u8],
    issuer: &str,
    subject: &str,
    not_before: &str,
    not_after: &str,
    is_ca: bool,
    add_critical_key_usage: bool,
) -> Vec<u8> {
    let mut tbs = Vec::new();
    tbs.extend_from_slice(&tlv(0x02, serial));
    tbs.extend_from_slice(&tlv(0x30, &[]));
    tbs.extend_from_slice(&rdn_cn(issuer));
    let mut validity = tlv(0x17, not_before.as_bytes());
    validity.extend_from_slice(&tlv(0x17, not_after.as_bytes()));
    tbs.extend_from_slice(&tlv(0x30, &validity));
    tbs.extend_from_slice(&rdn_cn(subject));

    let mut exts = Vec::new();
    // BasicConstraints extension
    let mut bc_inner = Vec::new();
    if is_ca {
        bc_inner.extend_from_slice(&tlv(0x01, &[0xFF]));
    }
    let mut bc_ext = tlv(0x06, OID_BASIC_CONSTRAINTS);
    bc_ext.extend_from_slice(&tlv(0x04, &tlv(0x30, &bc_inner)));
    exts.extend_from_slice(&tlv(0x30, &bc_ext));

    // Critical keyUsage extension must NOT make a CA:FALSE leaf cert look like a CA (#247).
    if add_critical_key_usage {
        let mut ku_ext = tlv(0x06, OID_KEY_USAGE);
        ku_ext.extend_from_slice(&tlv(0x01, &[0xFF])); // critical = TRUE
        ku_ext.extend_from_slice(&tlv(0x04, &[0x03, 0x02, 0x07, 0x80]));
        exts.extend_from_slice(&tlv(0x30, &ku_ext));
    }

    tbs.extend_from_slice(&tlv(0xA3, &tlv(0x30, &exts)));
    let mut cert_inner = tlv(0x30, &tbs);
    cert_inner.extend_from_slice(&tlv(0x30, &[]));
    tlv(0x30, &cert_inner)
}

#[test]
fn detects_ca_strictly_from_basic_constraints_and_orders_cms_chain() {
    let leaf_der = make_cert(
        &[0x02],
        "Test Root CA",
        "Alice Signer With Longer Name",
        "250101000000Z",
        "300101000000Z",
        false,
        true,
    );
    let root_der = make_cert(
        &[0x01],
        "Test Root CA",
        "Test Root CA",
        "200101000000Z",
        "350101000000Z",
        true,
        false,
    );

    let leaf = parse_x509_certificate(&leaf_der).expect("leaf");
    assert!(!leaf.is_ca, "critical keyUsage must not mark leaf as CA");
    assert_eq!(
        leaf.subject_cn.as_deref(),
        Some("Alice Signer With Longer Name")
    );

    // Put root FIRST in CMS bag (#247)
    let mut bag = root_der;
    bag.extend_from_slice(&leaf_der);
    let cms = tlv(0x30, &tlv(0xA0, &bag));
    let certs = extract_x509_from_pkcs7(&cms);
    assert_eq!(certs.len(), 2);

    let ordered = order_certificate_chain(&certs, None);
    assert_eq!(
        ordered[0].subject_cn.as_deref(),
        Some("Alice Signer With Longer Name")
    );
    assert_eq!(ordered[1].subject_cn.as_deref(), Some("Test Root CA"));
}

#[test]
fn rejects_expired_certs_and_same_cn_fake_ca_trust() {
    let expired_leaf = make_cert(
        &[0x10],
        "Test Root CA",
        "Old User",
        "200101000000Z",
        "210101000000Z",
        false,
        false,
    );
    let real_root = make_cert(
        &[0x01],
        "Test Root CA",
        "Test Root CA",
        "200101000000Z",
        "350101000000Z",
        true,
        false,
    );
    let fake_root = make_cert(
        &[0x99],
        "Test Root CA",
        "Test Root CA",
        "200101000000Z",
        "350101000000Z",
        true,
        false,
    );

    let real_fp = parse_x509_certificate(&real_root)
        .expect("real")
        .fingerprint_sha256;
    let leaf_info = parse_x509_certificate(&expired_leaf).expect("expired");
    let fake_info = parse_x509_certificate(&fake_root).expect("fake");

    let expired_report = evaluate_certificate_chain_at(
        &[leaf_info, parse_x509_certificate(&real_root).expect("r")],
        &[real_fp.as_str()],
        b"%PDF-1.7\n%%EOF",
        &[],
        Some("261225000000Z"),
    );
    assert_eq!(expired_report.chain_status, "expired");

    let valid_leaf = make_cert(
        &[0x11],
        "Test Root CA",
        "Current User",
        "250101000000Z",
        "300101000000Z",
        false,
        false,
    );
    let fake_report = evaluate_certificate_chain_at(
        &[parse_x509_certificate(&valid_leaf).expect("v"), fake_info],
        &[real_fp.as_str()],
        b"%PDF-1.7\n%%EOF",
        &[],
        Some("261225000000Z"),
    );
    assert_ne!(fake_report.chain_status, "trusted_ca");
    assert_eq!(fake_report.chain_status, "self_signed_untrusted");

    // Passing CN string instead of fingerprint must NOT trust the CA.
    let cn_only = evaluate_certificate_chain_at(
        &[
            parse_x509_certificate(&valid_leaf).expect("v"),
            parse_x509_certificate(&real_root).expect("r"),
        ],
        &["Test Root CA"],
        b"%PDF-1.7\n%%EOF",
        &[],
        Some("261225000000Z"),
    );
    assert_ne!(cn_only.chain_status, "trusted_ca");
}

#[test]
fn rejects_fake_dss_and_doctimestamp_strings_for_ltv() {
    let fake_pdf =
        b"%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\nBT (/DSS /DocTimeStamp) Tj ET\n%%EOF";
    assert!(!has_catalog_dss(fake_pdf));
    assert!(!has_doc_timestamp(fake_pdf, &[]));

    let real_pdf = concat!(
        "%PDF-1.7\n",
        "1 0 obj << /Type /Catalog /DSS 2 0 R >> endobj\n",
        "2 0 obj << /Certs [3 0 R] >> endobj\n",
        "4 0 obj << /Type /Sig /SubFilter /ETSI.RFC3161 /DocTimeStamp /ByteRange [0 1 2 3] /Contents <3000> >> endobj\n",
        "%%EOF"
    );
    assert!(has_catalog_dss(real_pdf.as_bytes()));
    assert!(has_doc_timestamp(real_pdf.as_bytes(), &[]));
}

#[test]
fn allows_sequential_multi_signatures_while_flagging_content_tampering() {
    let contents_hex = "308006092a864886f70d010702";
    let build_sig_block = |base_len: usize, obj_num: usize| -> String {
        let prefix = format!("{obj_num} 0 obj << /Type /Sig /ByteRange ");
        let mid = format!(" /Contents <{contents_hex}> >> endobj\n%%EOF");
        let len1 = base_len + prefix.len() + 34 + " /Contents ".len();
        let off2 = len1 + contents_hex.len() + 2;
        let len2 = " >> endobj\n%%EOF".len();
        let br = format!("[0 {len1} {off2} {len2}]");
        format!("{prefix}{br:<34}{mid}")
    };

    let base = "%PDF-1.7\n";
    let sig1 = build_sig_block(base.len(), 1);
    let after_sig1 = format!("{base}{sig1}\n");
    let sig2 = build_sig_block(after_sig1.len(), 2);
    let multi_signed = format!("{after_sig1}{sig2}");
    let report = verify_pdf_signatures(multi_signed.as_bytes());
    assert_eq!(report.signatures.len(), 2);
    assert_eq!(report.signatures[0].status, "unverified");
    assert_eq!(report.signatures[1].status, "unverified");
    assert!(report.all_valid_structure);

    // Tampered content stream between sig1 and sig2 must still warn.
    let tampered_mid =
        format!("{base}{sig1}\n3 0 obj << /Length 12 >> stream\nBT (X) Tj ET\nendstream endobj\n");
    let sig2_tampered = build_sig_block(tampered_mid.len(), 2);
    let tampered_doc = format!("{tampered_mid}{sig2_tampered}");
    let bad_report = verify_pdf_signatures(tampered_doc.as_bytes());
    assert_eq!(bad_report.signatures[0].status, "modified_after_signing");
    assert!(!bad_report.all_valid_structure);
}

#[test]
fn parses_rsa_key_bits_and_marks_weak_keys() {
    fn tlv(tag: u8, body: &[u8]) -> Vec<u8> {
        let mut out = vec![tag];
        let len = body.len();
        if len < 128 {
            out.push(u8::try_from(len).expect("len"));
        } else if len < 256 {
            out.push(0x81);
            out.push(u8::try_from(len).expect("len"));
        } else {
            out.push(0x82);
            out.push(u8::try_from((len >> 8) & 0xff).expect("hi"));
            out.push(u8::try_from(len & 0xff).expect("lo"));
        }
        out.extend_from_slice(body);
        out
    }
    let build_cert = |modulus_bytes: usize| {
        let mut n = vec![0x00, 0x80];
        n.resize(modulus_bytes + 1, 0x11);
        let rsa_seq = tlv(
            0x30,
            &[tlv(0x02, &n), tlv(0x02, &[0x01, 0x00, 0x01])].concat(),
        );
        let mut bit_str = vec![0x00];
        bit_str.extend_from_slice(&rsa_seq);
        let rsa_oid = tlv(
            0x06,
            &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x01],
        );
        let spki = tlv(0x30, &[tlv(0x30, &rsa_oid), tlv(0x03, &bit_str)].concat());
        let name = tlv(0x30, &[]);
        let validity = tlv(
            0x30,
            &[tlv(0x17, b"240101000000Z"), tlv(0x17, b"300101000000Z")].concat(),
        );
        let tbs = tlv(
            0x30,
            &[
                tlv(0x02, &[0x01]),
                tlv(0x30, &[]),
                name.clone(),
                validity,
                name,
                spki,
            ]
            .concat(),
        );
        tlv(0x30, &[tbs, tlv(0x30, &[]), tlv(0x03, &[0x00])].concat())
    };

    let weak = parse_x509_certificate(&build_cert(128)).expect("weak cert");
    assert_eq!(weak.key_algorithm.as_deref(), Some("RSA"));
    assert_eq!(weak.key_bits, Some(1024));
    assert!(weak.weak_key);

    let strong = parse_x509_certificate(&build_cert(256)).expect("strong cert");
    assert_eq!(strong.key_algorithm.as_deref(), Some("RSA"));
    assert_eq!(strong.key_bits, Some(2048));
    assert!(!strong.weak_key);
}
