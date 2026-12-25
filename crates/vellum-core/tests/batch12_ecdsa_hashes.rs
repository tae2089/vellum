use p256::ecdsa::{Signature as P256Sig, SigningKey as P256Sk};
use p384::ecdsa::{Signature as P384Sig, SigningKey as P384Sk};
use sha2::{Digest, Sha256, Sha384};
use signature::hazmat::PrehashSigner;
use vellum_core::cms_verify::{CmsVerifyOutcome, verify_cms_signature};

const OID_CN: &[u8] = &[0x55, 0x04, 0x03];
const OID_SHA256: &[u8] = &[0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01];
const OID_SHA384: &[u8] = &[0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x02];
const OID_EC_PUB: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01];
const OID_P256: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07];
const OID_P384: &[u8] = &[0x2B, 0x81, 0x04, 0x00, 0x22];
const OID_ECDSA_SHA256: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x04, 0x03, 0x02];
const OID_ECDSA_SHA384: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x04, 0x03, 0x03];
const OID_MD: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x09, 0x04];
const OID_SIGNED_DATA: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x07, 0x02];
const OID_DATA: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x07, 0x01];

fn enc_len(len: usize, out: &mut Vec<u8>) {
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

fn tlv(tag: u8, val: &[u8]) -> Vec<u8> {
    let mut out = vec![tag];
    enc_len(val.len(), &mut out);
    out.extend_from_slice(val);
    out
}

fn cn_name(cn: &str) -> Vec<u8> {
    let mut a = tlv(0x06, OID_CN);
    a.extend_from_slice(&tlv(0x0C, cn.as_bytes()));
    tlv(0x30, &tlv(0x31, &tlv(0x30, &a)))
}

fn build_cert(curve_oid: &[u8], pub_sec1: &[u8], sig_alg_oid: &[u8]) -> Vec<u8> {
    let mut spki_alg = tlv(0x06, OID_EC_PUB);
    spki_alg.extend_from_slice(&tlv(0x06, curve_oid));
    let mut bs = vec![0x00];
    bs.extend_from_slice(pub_sec1);
    let mut spki = tlv(0x30, &spki_alg);
    spki.extend_from_slice(&tlv(0x03, &bs));

    let alg_id = tlv(0x30, &tlv(0x06, sig_alg_oid));
    let mut tbs = tlv(0x02, &[0x01]);
    tbs.extend_from_slice(&alg_id);
    tbs.extend_from_slice(&cn_name("Signer"));
    let mut val = tlv(0x17, b"250101000000Z");
    val.extend_from_slice(&tlv(0x17, b"350101000000Z"));
    tbs.extend_from_slice(&tlv(0x30, &val));
    tbs.extend_from_slice(&cn_name("Signer"));
    tbs.extend_from_slice(&tlv(0x30, &spki));

    let mut inner = tlv(0x30, &tbs);
    inner.extend_from_slice(&alg_id);
    inner.extend_from_slice(&tlv(0x03, &[0x00, 0x00]));
    tlv(0x30, &inner)
}

fn build_cms(
    cert: &[u8],
    digest_oid: &[u8],
    sig_alg_oid: &[u8],
    msg_digest: &[u8],
    sign_fn: impl FnOnce(&[u8]) -> Vec<u8>,
) -> Vec<u8> {
    let mut md_attr = tlv(0x06, OID_MD);
    md_attr.extend_from_slice(&tlv(0x31, &tlv(0x04, msg_digest)));
    let attrs_val = tlv(0x30, &md_attr);
    let attrs_for_sig = tlv(0x31, &attrs_val);
    let attrs_for_der = tlv(0xA0, &attrs_val);
    let sig_der = sign_fn(&attrs_for_sig);

    let mut sid = cn_name("Signer");
    sid.extend_from_slice(&tlv(0x02, &[0x01]));
    let mut si = tlv(0x02, &[0x01]);
    si.extend_from_slice(&tlv(0x30, &sid));
    si.extend_from_slice(&tlv(0x30, &tlv(0x06, digest_oid)));
    si.extend_from_slice(&attrs_for_der);
    si.extend_from_slice(&tlv(0x30, &tlv(0x06, sig_alg_oid)));
    si.extend_from_slice(&tlv(0x04, &sig_der));

    let mut sd = tlv(0x02, &[0x01]);
    sd.extend_from_slice(&tlv(0x31, &tlv(0x30, &tlv(0x06, digest_oid))));
    sd.extend_from_slice(&tlv(0x30, &tlv(0x06, OID_DATA)));
    sd.extend_from_slice(&tlv(0xA0, cert));
    sd.extend_from_slice(&tlv(0x31, &tlv(0x30, &si)));

    let mut ci = tlv(0x06, OID_SIGNED_DATA);
    ci.extend_from_slice(&tlv(0xA0, &tlv(0x30, &sd)));
    tlv(0x30, &ci)
}

fn hash_bytes(oid: &[u8], a: &[u8], b: &[u8]) -> Vec<u8> {
    if oid == OID_SHA256 {
        let mut h = Sha256::new();
        h.update(a);
        h.update(b);
        h.finalize().to_vec()
    } else {
        let mut h = Sha384::new();
        h.update(a);
        h.update(b);
        h.finalize().to_vec()
    }
}

#[test]
fn verifies_all_four_ecdsa_curve_and_hash_combinations_549() {
    let p1 = b"%PDF-1.7\npart1";
    let p2 = b"part2%%EOF";
    let p256 = P256Sk::from_bytes((&[7u8; 32]).into()).expect("p256");
    let p384 = P384Sk::from_bytes((&[9u8; 48]).into()).expect("p384");

    for (digest_oid, sig_oid) in [
        (OID_SHA256, OID_ECDSA_SHA256),
        (OID_SHA384, OID_ECDSA_SHA384),
    ] {
        let md = hash_bytes(digest_oid, p1, p2);
        let cert256 = build_cert(
            OID_P256,
            p256.verifying_key().to_encoded_point(false).as_bytes(),
            sig_oid,
        );
        let cms256 = build_cms(&cert256, digest_oid, sig_oid, &md, |data| {
            let dig = hash_bytes(digest_oid, data, &[]);
            let sig: P256Sig = p256.sign_prehash(&dig).expect("sign p256");
            sig.to_der().as_bytes().to_vec()
        });
        assert_eq!(
            verify_cms_signature(&cms256, p1, p2),
            CmsVerifyOutcome::Verified
        );

        let cert384 = build_cert(
            OID_P384,
            p384.verifying_key().to_encoded_point(false).as_bytes(),
            sig_oid,
        );
        let cms384 = build_cms(&cert384, digest_oid, sig_oid, &md, |data| {
            let dig = hash_bytes(digest_oid, data, &[]);
            let sig: P384Sig = p384.sign_prehash(&dig).expect("sign p384");
            sig.to_der().as_bytes().to_vec()
        });
        assert_eq!(
            verify_cms_signature(&cms384, p1, p2),
            CmsVerifyOutcome::Verified
        );
    }

    // Unsupported sigAlg OID returns Unverified (never SignatureInvalid)
    let md = hash_bytes(OID_SHA256, p1, p2);
    let cert256 = build_cert(
        OID_P256,
        p256.verifying_key().to_encoded_point(false).as_bytes(),
        OID_ECDSA_SHA256,
    );
    let bad_alg_cms = build_cms(&cert256, OID_SHA256, &[0x2A, 0x03, 0x04, 0x05], &md, |_| {
        vec![0x30, 0x00]
    });
    assert_eq!(
        verify_cms_signature(&bad_alg_cms, p1, p2),
        CmsVerifyOutcome::Unverified
    );
}
