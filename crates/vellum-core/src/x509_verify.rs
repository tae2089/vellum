use rsa::BigUint;
use rsa::RsaPublicKey;
use rsa::pkcs1v15::{Signature as RsaSig, VerifyingKey as RsaKey};
use sha2::{Sha256 as RsaSha256, Sha384 as RsaSha384, Sha512 as RsaSha512};
use signature::Verifier;

use crate::cms_parse::{
    DigestAlg, EcCurve, OID_ECDSA_SHA256, OID_ECDSA_SHA384, OID_ECDSA_SHA512, OID_RSA_SHA256,
    OID_RSA_SHA384, OID_RSA_SHA512, OID_RSASSA_PSS, PublicKeyMaterial, parse_spki,
};
use crate::cms_verify::{CmsVerifyOutcome, verify_ecdsa, verify_rsa_pss};
use crate::sha256::{Sha256, digest_hex};
use crate::x509::{X509CertificateInfo, read_tlv};

const OID_BASIC_CONSTRAINTS: &[u8] = &[0x55, 0x1D, 0x13];
const OID_KEY_USAGE: &[u8] = &[0x55, 0x1D, 0x0F];

struct ParsedCert<'a> {
    fingerprint_sha256: String,
    tbs_der: &'a [u8],
    tbs_sig_alg_oid: &'a [u8],
    outer_sig_alg_oid: &'a [u8],
    outer_sig_alg_params: &'a [u8],
    sig_bytes: &'a [u8],
    issuer_der: &'a [u8],
    subject_der: &'a [u8],
    spki_key: Option<PublicKeyMaterial<'a>>,
    is_ca: bool,
    path_len_constraint: Option<u32>,
    key_cert_sign: Option<bool>,
}

fn parse_oid(alg_id_value: &[u8]) -> Option<&[u8]> {
    let oid = read_tlv(alg_id_value)?;
    (oid.tag == 0x06).then_some(oid.value)
}

fn parse_basic_constraints(ext_value: &[u8]) -> (bool, Option<u32>) {
    let Some(bc_seq) = read_tlv(ext_value) else {
        return (false, None);
    };
    if bc_seq.tag != 0x30 {
        return (false, None);
    }
    let Some(first) = read_tlv(bc_seq.value) else {
        return (false, None);
    };
    if first.tag != 0x01 || first.value != [0xFF] {
        return (false, None);
    }
    let path_len = read_tlv(first.rest).and_then(|tlv| {
        if tlv.tag != 0x02 || tlv.value.is_empty() || tlv.value.len() > 4 {
            return None;
        }
        if tlv.value[0] & 0x80 != 0 {
            return None;
        }
        let mut n = 0u32;
        for &b in tlv.value {
            n = (n << 8) | u32::from(b);
        }
        Some(n)
    });
    (true, path_len)
}

fn parse_key_usage_cert_sign(ext_value: &[u8]) -> Option<bool> {
    let bs = read_tlv(ext_value)?;
    if bs.tag != 0x03 || bs.value.is_empty() {
        return Some(false);
    }
    let unused = usize::from(bs.value[0]);
    let bytes = &bs.value[1..];
    if bytes.is_empty() || unused > 7 {
        return Some(false);
    }
    // Bit 5 (keyCertSign) is MSB-indexed bit 5 of byte 0 (mask 0x04).
    let total_bits = bytes.len() * 8 - unused;
    if total_bits <= 5 {
        return Some(false);
    }
    Some((bytes[0] & 0x04) != 0)
}

fn parse_extensions(tbs_rest: &[u8]) -> (bool, Option<u32>, Option<bool>) {
    let mut is_ca = false;
    let mut path_len = None;
    let mut key_cert_sign = None;
    let mut cur = tbs_rest;
    while let Some(item) = read_tlv(cur) {
        cur = item.rest;
        if item.tag != 0xA3 {
            continue;
        }
        let Some(exts_seq) = read_tlv(item.value) else {
            break;
        };
        if exts_seq.tag != 0x30 {
            break;
        }
        let mut ext_cur = exts_seq.value;
        while let Some(ext) = read_tlv(ext_cur) {
            ext_cur = ext.rest;
            if ext.tag != 0x30 {
                continue;
            }
            let Some(oid) = read_tlv(ext.value) else {
                continue;
            };
            if oid.tag != 0x06 {
                continue;
            }
            let mut next = read_tlv(oid.rest);
            if let Some(ref maybe_crit) = next
                && maybe_crit.tag == 0x01
            {
                next = read_tlv(maybe_crit.rest);
            }
            let Some(val_octet) = next else {
                continue;
            };
            if val_octet.tag != 0x04 {
                continue;
            }
            if oid.value == OID_BASIC_CONSTRAINTS {
                (is_ca, path_len) = parse_basic_constraints(val_octet.value);
            } else if oid.value == OID_KEY_USAGE {
                key_cert_sign = parse_key_usage_cert_sign(val_octet.value);
            }
        }
    }
    (is_ca, path_len, key_cert_sign)
}

fn parse_raw_cert(cert_der: &[u8]) -> Option<ParsedCert<'_>> {
    let cert_seq = read_tlv(cert_der)?;
    if cert_seq.tag != 0x30 {
        return None;
    }
    let full_cert = &cert_der[..cert_der.len() - cert_seq.rest.len()];
    let tbs_tlv = read_tlv(cert_seq.value)?;
    if tbs_tlv.tag != 0x30 {
        return None;
    }
    let tbs_der = &cert_seq.value[..cert_seq.value.len() - tbs_tlv.rest.len()];

    let outer_sig_alg = read_tlv(tbs_tlv.rest)?;
    let sig_bits = read_tlv(outer_sig_alg.rest)?;
    if outer_sig_alg.tag != 0x30
        || sig_bits.tag != 0x03
        || sig_bits.value.len() < 2
        || sig_bits.value[0] != 0x00
    {
        return None;
    }
    let outer_oid_tlv = read_tlv(outer_sig_alg.value)?;
    let (outer_sig_alg_oid, outer_sig_alg_params) =
        (outer_oid_tlv.tag == 0x06).then_some((outer_oid_tlv.value, outer_oid_tlv.rest))?;
    let sig_bytes = &sig_bits.value[1..];

    let first = read_tlv(tbs_tlv.value)?;
    let serial = if first.tag == 0xA0 {
        read_tlv(first.rest)?
    } else {
        first
    };
    if serial.tag != 0x02 {
        return None;
    }
    let tbs_sig_alg = read_tlv(serial.rest)?;
    if tbs_sig_alg.tag != 0x30 {
        return None;
    }
    let tbs_sig_alg_oid = parse_oid(tbs_sig_alg.value)?;

    let issuer_src = tbs_sig_alg.rest;
    let issuer = read_tlv(issuer_src)?;
    if issuer.tag != 0x30 {
        return None;
    }
    let issuer_der = &issuer_src[..issuer_src.len() - issuer.rest.len()];

    let validity = read_tlv(issuer.rest)?;
    if validity.tag != 0x30 {
        return None;
    }
    let subject_src = validity.rest;
    let subject = read_tlv(subject_src)?;
    if subject.tag != 0x30 {
        return None;
    }
    let subject_der = &subject_src[..subject_src.len() - subject.rest.len()];

    let spki = read_tlv(subject.rest)?;
    let spki_key = (spki.tag == 0x30).then(|| parse_spki(spki.value)).flatten();
    let (is_ca, path_len_constraint, key_cert_sign) = parse_extensions(spki.rest);

    let mut hasher = Sha256::new();
    hasher.update(full_cert);
    let fingerprint_sha256 = digest_hex(&hasher.finalize());

    Some(ParsedCert {
        fingerprint_sha256,
        tbs_der,
        tbs_sig_alg_oid,
        outer_sig_alg_oid,
        outer_sig_alg_params,
        sig_bytes,
        issuer_der,
        subject_der,
        spki_key,
        is_ca,
        path_len_constraint,
        key_cert_sign,
    })
}

fn extract_cms_raw_certs(cms_der: &[u8]) -> Vec<ParsedCert<'_>> {
    let mut certs = Vec::new();
    let Some(content_info) = read_tlv(cms_der) else {
        return certs;
    };
    if content_info.tag != 0x30 {
        return certs;
    }
    let Some(content_oid) = read_tlv(content_info.value) else {
        return certs;
    };
    let Some(explicit) = read_tlv(content_oid.rest) else {
        return certs;
    };
    if explicit.tag != 0xA0 {
        return certs;
    }
    let Some(signed_data) = read_tlv(explicit.value) else {
        return certs;
    };
    if signed_data.tag != 0x30 {
        return certs;
    }
    let mut cur = signed_data.value;
    while let Some(field) = read_tlv(cur) {
        cur = field.rest;
        if field.tag != 0xA0 {
            continue;
        }
        let mut cert_cur = field.value;
        while let Some(cert_tlv) = read_tlv(cert_cur) {
            let raw_len = cert_cur.len() - cert_tlv.rest.len();
            if cert_tlv.tag == 0x30
                && let Some(parsed) = parse_raw_cert(&cert_cur[..raw_len])
            {
                certs.push(parsed);
            }
            cert_cur = cert_tlv.rest;
        }
    }
    certs
}

fn verify_rsa_cert(n: &[u8], e: &[u8], oid: &[u8], params: &[u8], tbs: &[u8], sig: &[u8]) -> bool {
    if oid == OID_RSASSA_PSS {
        return verify_rsa_pss(n, e, params, tbs, sig) == CmsVerifyOutcome::Verified;
    }
    let Ok(pk) = RsaPublicKey::new(BigUint::from_bytes_be(n), BigUint::from_bytes_be(e)) else {
        return false;
    };
    let Ok(rsa_sig) = RsaSig::try_from(sig) else {
        return false;
    };
    match oid {
        OID_RSA_SHA256 => RsaKey::<RsaSha256>::new(pk).verify(tbs, &rsa_sig).is_ok(),
        OID_RSA_SHA384 => RsaKey::<RsaSha384>::new(pk).verify(tbs, &rsa_sig).is_ok(),
        OID_RSA_SHA512 => RsaKey::<RsaSha512>::new(pk).verify(tbs, &rsa_sig).is_ok(),
        _ => false,
    }
}

fn verify_ec_cert(curve: EcCurve, point: &[u8], oid: &[u8], tbs: &[u8], sig: &[u8]) -> bool {
    let alg = match oid {
        OID_ECDSA_SHA256 => DigestAlg::Sha256,
        OID_ECDSA_SHA384 => DigestAlg::Sha384,
        OID_ECDSA_SHA512 => DigestAlg::Sha512,
        _ => return false,
    };
    verify_ecdsa(curve, point, alg, tbs, sig) == CmsVerifyOutcome::Verified
}

fn verify_cert_signature(child: &ParsedCert<'_>, issuer: &ParsedCert<'_>) -> bool {
    if child.outer_sig_alg_oid != child.tbs_sig_alg_oid {
        return false;
    }
    let Some(ref issuer_key) = issuer.spki_key else {
        return false;
    };
    match issuer_key {
        PublicKeyMaterial::Rsa { n, e } => verify_rsa_cert(
            n,
            e,
            child.outer_sig_alg_oid,
            child.outer_sig_alg_params,
            child.tbs_der,
            child.sig_bytes,
        ),
        PublicKeyMaterial::Ec { curve, point } => verify_ec_cert(
            *curve,
            point,
            child.outer_sig_alg_oid,
            child.tbs_der,
            child.sig_bytes,
        ),
    }
}

/// Extracts `(fingerprint_sha256, issuer_der, subject_der)` for raw certs inside CMS `SignedData`.
pub(crate) fn extract_cms_cert_dns(cms_der: &[u8]) -> Vec<(String, &[u8], &[u8])> {
    extract_cms_raw_certs(cms_der)
        .into_iter()
        .map(|c| (c.fingerprint_sha256, c.issuer_der, c.subject_der))
        .collect()
}

/// Cryptographically verifies an ordered certificate chain (leaf -> intermediate -> root)
/// against raw X.509 DER certificates inside the CMS `SignedData` `[0]` bag (#547).
/// Fails closed on unknown algorithms, non-CA issuers, missing `keyCertSign`, or `pathLenConstraint`.
pub(crate) fn verify_ordered_chain_crypto(ordered: &[X509CertificateInfo], cms_der: &[u8]) -> bool {
    if ordered.len() < 2 {
        return true;
    }
    let raw_certs = extract_cms_raw_certs(cms_der);
    let mut matched = Vec::with_capacity(ordered.len());
    for info in ordered {
        let Some(found) = raw_certs.iter().find(|c| {
            c.fingerprint_sha256
                .eq_ignore_ascii_case(&info.fingerprint_sha256)
        }) else {
            return false;
        };
        matched.push(found);
    }
    for (idx, pair) in matched.windows(2).enumerate() {
        let child = pair[0];
        let issuer = pair[1];
        if child.issuer_der != issuer.subject_der {
            return false;
        }
        if !issuer.is_ca || issuer.key_cert_sign == Some(false) {
            return false;
        }
        if let Some(max_len) = issuer.path_len_constraint
            && idx > max_len as usize
        {
            return false;
        }
        if !verify_cert_signature(child, issuer) {
            return false;
        }
    }
    true
}
