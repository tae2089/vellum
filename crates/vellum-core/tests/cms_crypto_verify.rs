use std::fmt::Write;

use p256::ecdsa::{Signature as P256Sig, SigningKey as P256SigningKey};
use rand_chacha::ChaCha20Rng;
use rand_core::SeedableRng;
use rsa::pkcs1v15::{Signature as RsaSig, SigningKey as RsaSigningKey};
use rsa::traits::PublicKeyParts;
use rsa::{RsaPrivateKey, RsaPublicKey};
use sha2::{Digest, Sha256};
use signature::{SignatureEncoding, Signer};
use vellum_core::{CmsVerifyOutcome, verify_cms_signature, verify_pdf_signatures};

const OID_SIGNED_DATA: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x07, 0x02];
const OID_DATA: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x07, 0x01];
const OID_SHA256: &[u8] = &[0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01];
const OID_CONTENT_TYPE: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x09, 0x03];
const OID_MESSAGE_DIGEST: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x09, 0x04];
const OID_RSA_ENC: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x01];
const OID_RSA_SHA256: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x0B];
const OID_EC_PUBLIC_KEY: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01];
const OID_SECP256R1: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07];
const OID_ECDSA_SHA256: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x04, 0x03, 0x02];
const OID_CN: &[u8] = &[0x55, 0x04, 0x03];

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

fn der_int_be(bytes: &[u8]) -> Vec<u8> {
    let mut body = Vec::with_capacity(bytes.len() + 1);
    let trimmed = bytes
        .iter()
        .position(|&b| b != 0)
        .map_or(&[0u8][..], |i| &bytes[i..]);
    if trimmed[0] & 0x80 != 0 {
        body.push(0x00);
    }
    body.extend_from_slice(trimmed);
    der_tlv(0x02, &body)
}

fn der_name_cn(cn: &str) -> Vec<u8> {
    der_seq(&[der_set(&[der_seq(&[
        der_oid(OID_CN),
        der_tlv(0x0C, cn.as_bytes()),
    ])])])
}

fn der_bit_string(bytes: &[u8]) -> Vec<u8> {
    let mut body = Vec::with_capacity(bytes.len() + 1);
    body.push(0x00);
    body.extend_from_slice(bytes);
    der_tlv(0x03, &body)
}

fn build_x509_cert(serial: &[u8], cn: &str, spki: Vec<u8>, sig_alg_oid: &[u8]) -> Vec<u8> {
    let version = der_tlv(0xA0, &der_int_be(&[2]));
    let alg = der_seq(&[der_oid(sig_alg_oid)]);
    let name = der_name_cn(cn);
    let validity = der_seq(&[
        der_tlv(0x17, b"240101000000Z"),
        der_tlv(0x17, b"350101000000Z"),
    ]);
    let tbs = der_seq(&[
        version,
        der_int_be(serial),
        alg.clone(),
        name.clone(),
        validity,
        name,
        spki,
    ]);
    der_seq(&[tbs, alg, der_bit_string(&[0x01, 0x02])])
}

fn build_cms(
    cert: &[u8],
    serial: &[u8],
    cn: &str,
    sig_alg_oid: &[u8],
    digest: &[u8],
    sign_fn: impl FnOnce(&[u8]) -> Vec<u8>,
) -> Vec<u8> {
    let attr_ct = der_seq(&[der_oid(OID_CONTENT_TYPE), der_set(&[der_oid(OID_DATA)])]);
    let attr_md = der_seq(&[
        der_oid(OID_MESSAGE_DIGEST),
        der_set(&[der_tlv(0x04, digest)]),
    ]);
    let attrs_body = [attr_ct, attr_md].concat();
    let signed_attrs_for_sig = der_tlv(0x31, &attrs_body);
    let signed_attrs_implicit = der_tlv(0xA0, &attrs_body);
    let sig_bytes = sign_fn(&signed_attrs_for_sig);

    let sid = der_seq(&[der_name_cn(cn), der_int_be(serial)]);
    let digest_alg = der_seq(&[der_oid(OID_SHA256)]);
    let sig_alg = der_seq(&[der_oid(sig_alg_oid)]);
    let signer_info = der_seq(&[
        der_int_be(&[1]),
        sid,
        digest_alg.clone(),
        signed_attrs_implicit,
        sig_alg,
        der_tlv(0x04, &sig_bytes),
    ]);
    let signed_data = der_seq(&[
        der_int_be(&[1]),
        der_set(&[digest_alg]),
        der_seq(&[der_oid(OID_DATA)]),
        der_tlv(0xA0, cert),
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
    build_cms_fn: impl FnOnce(&[u8], &[u8]) -> Vec<u8>,
) -> Vec<u8> {
    let prefix = b"%PDF-1.7\n1 0 obj << /Type /Sig /ByteRange ";
    let mid_head = b" /Contents ";
    let mid_tail = b" >> endobj\n%%EOF";
    let off1 = 0usize;
    let len1 = prefix.len() + 30 + mid_head.len();
    let contents_token_len = contents_hex_len + 2;
    let off2 = len1 + contents_token_len;
    let len2 = mid_tail.len();
    let br_padded = format!("{:<30}", format!("[{off1} {len1} {off2} {len2}]"));

    let mut part1 = Vec::new();
    part1.extend_from_slice(prefix);
    part1.extend_from_slice(br_padded.as_bytes());
    part1.extend_from_slice(mid_head);

    let cms = build_cms_fn(&part1, mid_tail);
    let mut hex = to_hex(&cms);
    assert!(
        hex.len() <= contents_hex_len,
        "cms hex overflow: {} > {}",
        hex.len(),
        contents_hex_len
    );
    hex.extend(std::iter::repeat_n(
        '0',
        contents_hex_len.saturating_sub(hex.len()),
    ));

    let mut pdf = Vec::new();
    pdf.extend_from_slice(&part1);
    pdf.push(b'<');
    pdf.extend_from_slice(hex.as_bytes());
    pdf.push(b'>');
    pdf.extend_from_slice(mid_tail);
    pdf
}

fn p256_spki(sk: &P256SigningKey) -> Vec<u8> {
    let point = sk.verifying_key().to_encoded_point(false);
    der_seq(&[
        der_seq(&[der_oid(OID_EC_PUBLIC_KEY), der_oid(OID_SECP256R1)]),
        der_bit_string(point.as_bytes()),
    ])
}

#[test]
fn verifies_real_ecdsa_p256_cms_and_rejects_tampering() {
    let sk = P256SigningKey::from_slice(&[7u8; 32]).expect("p256 key");
    let cert = build_x509_cert(
        &[0x11],
        "Vellum EC Signer",
        p256_spki(&sk),
        OID_ECDSA_SHA256,
    );

    let pdf = embed_signed_pdf(1024, |p1, p2| {
        let mut h = Sha256::new();
        h.update(p1);
        h.update(p2);
        let digest = h.finalize();
        build_cms(
            &cert,
            &[0x11],
            "Vellum EC Signer",
            OID_ECDSA_SHA256,
            &digest,
            |msg| {
                let sig: P256Sig = sk.sign(msg);
                sig.to_der().as_bytes().to_vec()
            },
        )
    });

    let report = verify_pdf_signatures(&pdf);
    assert!(report.has_signatures);
    assert!(report.all_valid_structure);
    assert!(report.all_cryptographically_verified);
    assert_eq!(report.signatures[0].status, "valid");
    assert!(report.signatures[0].cryptographically_verified);

    // Tamper signed content byte -> messageDigest mismatch
    let mut tampered_doc = pdf.clone();
    tampered_doc[4] = b'2';
    let bad_digest = verify_pdf_signatures(&tampered_doc);
    assert_eq!(bad_digest.signatures[0].status, "invalid_digest");
    assert!(!bad_digest.signatures[0].cryptographically_verified);
    assert!(!bad_digest.all_cryptographically_verified);

    // Tamper signature byte inside CMS hex -> invalid_signature
    let mut h = Sha256::new();
    h.update(b"part1");
    h.update(b"part2");
    let digest = h.finalize();
    let mut cms = build_cms(
        &cert,
        &[0x11],
        "Vellum EC Signer",
        OID_ECDSA_SHA256,
        &digest,
        |msg| {
            let sig: P256Sig = sk.sign(msg);
            sig.to_der().as_bytes().to_vec()
        },
    );
    assert_eq!(
        verify_cms_signature(&cms, b"part1", b"part2"),
        CmsVerifyOutcome::Verified
    );
    let last_idx = cms.len() - 1;
    cms[last_idx] ^= 0xFF;
    assert_eq!(
        verify_cms_signature(&cms, b"part1", b"part2"),
        CmsVerifyOutcome::SignatureInvalid
    );
    assert_eq!(
        verify_cms_signature(&cms, b"wrong", b"part2"),
        CmsVerifyOutcome::DigestMismatch
    );
}

#[test]
fn verifies_real_rsa_cms_signature() {
    let mut rng = ChaCha20Rng::seed_from_u64(42);
    let priv_key = RsaPrivateKey::new(&mut rng, 1024).expect("rsa key");
    let pub_key = RsaPublicKey::from(&priv_key);
    let rsa_pub_seq = der_seq(&[
        der_int_be(&pub_key.n().to_bytes_be()),
        der_int_be(&pub_key.e().to_bytes_be()),
    ]);
    let spki = der_seq(&[
        der_seq(&[der_oid(OID_RSA_ENC), der_tlv(0x05, &[])]),
        der_bit_string(&rsa_pub_seq),
    ]);
    let cert = build_x509_cert(&[0x22], "Vellum RSA Signer", spki, OID_RSA_SHA256);
    let signing_key = RsaSigningKey::<Sha256>::new(priv_key);

    let pdf = embed_signed_pdf(2048, |p1, p2| {
        let mut h = Sha256::new();
        h.update(p1);
        h.update(p2);
        let digest = h.finalize();
        build_cms(
            &cert,
            &[0x22],
            "Vellum RSA Signer",
            OID_RSA_SHA256,
            &digest,
            |msg| {
                let sig: RsaSig = signing_key.sign(msg);
                sig.to_vec()
            },
        )
    });

    let report = verify_pdf_signatures(&pdf);
    assert!(report.all_cryptographically_verified);
    assert_eq!(report.signatures[0].status, "valid");

    // Flipping a byte in the PDF body yields invalid_digest
    let mut tampered = pdf;
    tampered[2] = b'X';
    assert_eq!(
        verify_pdf_signatures(&tampered).signatures[0].status,
        "invalid_digest"
    );
}

#[test]
fn verifies_rsassa_pss_cms_signature_and_rejects_bad_params() {
    use rsa::pss::BlindedSigningKey;
    use signature::RandomizedSigner;
    const OID_MGF1: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x08];
    const OID_RSASSA_PSS: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x0A];
    const OID_SHA1: &[u8] = &[0x2B, 0x0E, 0x03, 0x02, 0x1A];
    let mut rng = ChaCha20Rng::seed_from_u64(99);
    let priv_key = RsaPrivateKey::new(&mut rng, 1024).expect("rsa key");
    let pk = RsaPublicKey::from(&priv_key);
    let spki = der_seq(&[
        der_seq(&[der_oid(OID_RSA_ENC), der_tlv(0x05, &[])]),
        der_bit_string(&der_seq(&[
            der_int_be(&pk.n().to_bytes_be()),
            der_int_be(&pk.e().to_bytes_be()),
        ])),
    ]);
    let cert = build_x509_cert(&[0x33], "Vellum PSS Signer", spki, OID_RSA_SHA256);
    let pss_key = BlindedSigningKey::<Sha256>::new(priv_key);
    let digest = Sha256::new()
        .chain_update(b"part1")
        .chain_update(b"part2")
        .finalize();
    let attrs = [
        der_seq(&[der_oid(OID_CONTENT_TYPE), der_set(&[der_oid(OID_DATA)])]),
        der_seq(&[
            der_oid(OID_MESSAGE_DIGEST),
            der_set(&[der_tlv(0x04, &digest)]),
        ]),
    ]
    .concat();
    let mut make_pss_cms = |hash_oid: &[u8], salt_len: u8, flip_sig: bool| {
        let mut sig = pss_key
            .sign_with_rng(&mut rng, &der_tlv(0x31, &attrs))
            .to_vec();
        if flip_sig {
            *sig.last_mut().expect("sig") ^= 0xFF;
        }
        let ha = der_seq(&[der_oid(hash_oid)]);
        let pss = der_seq(&[
            der_tlv(0xA0, &ha),
            der_tlv(0xA1, &der_seq(&[der_oid(OID_MGF1), ha.clone()])),
            der_tlv(0xA2, &der_int_be(&[salt_len])),
        ]);
        let si = der_seq(&[
            der_int_be(&[1]),
            der_seq(&[der_name_cn("Vellum PSS Signer"), der_int_be(&[0x33])]),
            der_seq(&[der_oid(OID_SHA256)]),
            der_tlv(0xA0, &attrs),
            der_seq(&[der_oid(OID_RSASSA_PSS), pss]),
            der_tlv(0x04, &sig),
        ]);
        let sd = der_seq(&[
            der_int_be(&[1]),
            der_set(&[der_seq(&[der_oid(OID_SHA256)])]),
            der_seq(&[der_oid(OID_DATA)]),
            der_tlv(0xA0, &cert),
            der_set(&[si]),
        ]);
        der_seq(&[der_oid(OID_SIGNED_DATA), der_tlv(0xA0, &sd)])
    };
    assert_eq!(
        verify_cms_signature(&make_pss_cms(OID_SHA256, 32, false), b"part1", b"part2"),
        CmsVerifyOutcome::Verified
    );
    assert_eq!(
        verify_cms_signature(&make_pss_cms(OID_SHA256, 32, true), b"part1", b"part2"),
        CmsVerifyOutcome::SignatureInvalid
    );
    assert_eq!(
        verify_cms_signature(&make_pss_cms(OID_SHA1, 20, false), b"part1", b"part2"),
        CmsVerifyOutcome::Unverified
    );
}
