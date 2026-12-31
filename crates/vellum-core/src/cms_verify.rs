use p256::ecdsa::{Signature as P256Sig, VerifyingKey as P256Key};
use p384::ecdsa::{Signature as P384Sig, VerifyingKey as P384Key};
use rsa::pkcs1v15::{Signature as RsaSig, VerifyingKey as RsaKey};
use rsa::pss::Pss;
use rsa::{BoxedUint, PublicKey as RsaPublicKey};
use sha2::{Digest, Sha256, Sha384, Sha512};
use signature::Verifier;
use signature::hazmat::PrehashVerifier;

use crate::cms_parse::{
    DigestAlg, EcCurve, OID_EC_PUBLIC_KEY, OID_ECDSA_SHA256, OID_ECDSA_SHA384, OID_ECDSA_SHA512,
    OID_MGF1, OID_RSA_ENC, OID_RSA_SHA256, OID_RSA_SHA384, OID_RSA_SHA512, OID_RSASSA_PSS,
    PublicKeyMaterial, parse_digest_alg, parse_signed_data,
};
use crate::x509::read_tlv;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct RsaPssParams {
    hash_alg: DigestAlg,
    salt_len: usize,
}

fn parse_der_small_uint(bytes: &[u8]) -> Option<usize> {
    if bytes.is_empty() || bytes.len() > 4 || (bytes[0] & 0x80) != 0 {
        return None;
    }
    bytes
        .iter()
        .try_fold(0usize, |acc, &b| Some((acc << 8) | usize::from(b)))
}

fn parse_rsa_pss_params(params_der: &[u8]) -> Option<RsaPssParams> {
    let seq = read_tlv(params_der)?;
    if seq.tag != 0x30 || !seq.rest.is_empty() {
        return None;
    }
    let (mut hash_alg, mut mgf_hash_alg, mut salt_len, mut trailer) = (None, None, 20usize, 1usize);
    let mut cur = seq.value;
    while let Some(field) = read_tlv(cur) {
        cur = field.rest;
        match field.tag {
            0xA0 => {
                let alg_id = read_tlv(field.value).filter(|t| t.tag == 0x30)?;
                hash_alg = Some(parse_digest_alg(alg_id.value)?);
            }
            0xA1 => {
                let mgf = read_tlv(field.value).filter(|t| t.tag == 0x30)?;
                let oid = read_tlv(mgf.value).filter(|t| t.tag == 0x06 && t.value == OID_MGF1)?;
                let h = read_tlv(oid.rest).filter(|t| t.tag == 0x30)?;
                mgf_hash_alg = Some(parse_digest_alg(h.value)?);
            }
            0xA2 => {
                let s = read_tlv(field.value).filter(|t| t.tag == 0x02)?;
                salt_len = parse_der_small_uint(s.value)?;
            }
            0xA3 => {
                let tr = read_tlv(field.value).filter(|t| t.tag == 0x02)?;
                trailer = parse_der_small_uint(tr.value)?;
            }
            _ => return None,
        }
    }
    let (hash_alg, mgf_hash_alg) = (hash_alg?, mgf_hash_alg?);
    (trailer == 1 && hash_alg == mgf_hash_alg).then_some(RsaPssParams { hash_alg, salt_len })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CmsVerifyOutcome {
    Verified,
    DigestMismatch,
    SignatureInvalid,
    Unverified,
}

pub(crate) fn compute_range_digest(alg: DigestAlg, part1: &[u8], part2: &[u8]) -> Vec<u8> {
    match alg {
        DigestAlg::Sha256 => {
            let mut h = Sha256::new();
            h.update(part1);
            h.update(part2);
            h.finalize().to_vec()
        }
        DigestAlg::Sha384 => {
            let mut h = Sha384::new();
            h.update(part1);
            h.update(part2);
            h.finalize().to_vec()
        }
        DigestAlg::Sha512 => {
            let mut h = Sha512::new();
            h.update(part1);
            h.update(part2);
            h.finalize().to_vec()
        }
    }
}

/// Longest accepted RSA modulus, which bounds the work an untrusted file can cause.
const MAX_RSA_MODULUS_BITS: usize = 4096;

/// Builds an RSA public key from big-endian `modulus` and `exponent` bytes.
///
/// Returns `None` for malformed keys and for moduli longer than
/// [`MAX_RSA_MODULUS_BITS`]. Short keys are accepted: this module reports whether
/// a signature matches its key, not whether the key is strong enough.
pub(crate) fn rsa_public_key(modulus: &[u8], exponent: &[u8]) -> Option<RsaPublicKey> {
    RsaPublicKey::new_with_size_limits(
        BoxedUint::from_be_slice_vartime(modulus),
        BoxedUint::from_be_slice_vartime(exponent),
        1..=MAX_RSA_MODULUS_BITS,
    )
    .ok()
}

fn verify_rsa_pkcs1v15(
    n: &[u8],
    e: &[u8],
    alg: DigestAlg,
    message: &[u8],
    sig: &[u8],
) -> CmsVerifyOutcome {
    let Some(pk) = rsa_public_key(n, e) else {
        return CmsVerifyOutcome::Unverified;
    };
    let Ok(rsa_sig) = RsaSig::try_from(sig) else {
        return CmsVerifyOutcome::SignatureInvalid;
    };
    let ok = match alg {
        DigestAlg::Sha256 => RsaKey::<Sha256>::new(pk).verify(message, &rsa_sig).is_ok(),
        DigestAlg::Sha384 => RsaKey::<Sha384>::new(pk).verify(message, &rsa_sig).is_ok(),
        DigestAlg::Sha512 => RsaKey::<Sha512>::new(pk).verify(message, &rsa_sig).is_ok(),
    };
    if ok {
        CmsVerifyOutcome::Verified
    } else {
        CmsVerifyOutcome::SignatureInvalid
    }
}

pub(crate) fn verify_rsa_pss(
    n: &[u8],
    e: &[u8],
    params_der: &[u8],
    message: &[u8],
    sig: &[u8],
) -> CmsVerifyOutcome {
    let Some(params) = parse_rsa_pss_params(params_der) else {
        return CmsVerifyOutcome::Unverified;
    };
    let Some(pk) = rsa_public_key(n, e) else {
        return CmsVerifyOutcome::Unverified;
    };
    let digest = compute_range_digest(params.hash_alg, message, &[]);
    let salt = params.salt_len;
    let verified = match params.hash_alg {
        DigestAlg::Sha256 => pk.verify(Pss::<Sha256>::new_with_salt(salt), &digest, sig),
        DigestAlg::Sha384 => pk.verify(Pss::<Sha384>::new_with_salt(salt), &digest, sig),
        DigestAlg::Sha512 => pk.verify(Pss::<Sha512>::new_with_salt(salt), &digest, sig),
    };
    if verified.is_ok() {
        CmsVerifyOutcome::Verified
    } else {
        CmsVerifyOutcome::SignatureInvalid
    }
}

pub(crate) fn verify_ecdsa(
    curve: EcCurve,
    point: &[u8],
    alg: DigestAlg,
    message: &[u8],
    sig: &[u8],
) -> CmsVerifyOutcome {
    let prehash = compute_range_digest(alg, message, &[]);
    match curve {
        EcCurve::P256 => {
            let Ok(vk) = P256Key::from_sec1_bytes(point) else {
                return CmsVerifyOutcome::Unverified;
            };
            let Ok(parsed) = P256Sig::from_der(sig) else {
                return CmsVerifyOutcome::SignatureInvalid;
            };
            if vk.verify_prehash(&prehash, &parsed).is_ok() {
                CmsVerifyOutcome::Verified
            } else {
                CmsVerifyOutcome::SignatureInvalid
            }
        }
        EcCurve::P384 => {
            let Ok(vk) = P384Key::from_sec1_bytes(point) else {
                return CmsVerifyOutcome::Unverified;
            };
            let Ok(parsed) = P384Sig::from_der(sig) else {
                return CmsVerifyOutcome::SignatureInvalid;
            };
            if vk.verify_prehash(&prehash, &parsed).is_ok() {
                CmsVerifyOutcome::Verified
            } else {
                CmsVerifyOutcome::SignatureInvalid
            }
        }
    }
}

fn is_supported_sig_alg(oid: &[u8], key: &PublicKeyMaterial<'_>) -> bool {
    match key {
        PublicKeyMaterial::Rsa { .. } => matches!(
            oid,
            OID_RSA_ENC | OID_RSASSA_PSS | OID_RSA_SHA256 | OID_RSA_SHA384 | OID_RSA_SHA512
        ),
        PublicKeyMaterial::Ec { .. } => matches!(
            oid,
            OID_EC_PUBLIC_KEY | OID_ECDSA_SHA256 | OID_ECDSA_SHA384 | OID_ECDSA_SHA512
        ),
    }
}

pub(crate) struct SignerCryptoInput<'a> {
    pub(crate) key: &'a PublicKeyMaterial<'a>,
    pub(crate) digest_alg: DigestAlg,
    pub(crate) signed_attrs_raw: Option<&'a [u8]>,
    pub(crate) message_digest: Option<&'a [u8]>,
    pub(crate) sig_alg_oid: &'a [u8],
    pub(crate) sig_alg_params: &'a [u8],
    pub(crate) signature: &'a [u8],
}

pub(crate) fn verify_cms_key_signature(
    input: &SignerCryptoInput<'_>,
    part1: &[u8],
    part2: &[u8],
) -> CmsVerifyOutcome {
    if !is_supported_sig_alg(input.sig_alg_oid, input.key) {
        return CmsVerifyOutcome::Unverified;
    }
    let message: Vec<u8> = if let Some(raw_attrs) = input.signed_attrs_raw {
        let Some(expected_digest) = input.message_digest else {
            return CmsVerifyOutcome::Unverified;
        };
        let actual_digest = compute_range_digest(input.digest_alg, part1, part2);
        if actual_digest.as_slice() != expected_digest {
            return CmsVerifyOutcome::DigestMismatch;
        }
        // RFC 5652 §5.4: replace implicit `[0]` (0xA0) tag with universal SET OF (0x31).
        let mut retagged = Vec::with_capacity(raw_attrs.len());
        retagged.push(0x31);
        retagged.extend_from_slice(&raw_attrs[1..]);
        retagged
    } else {
        let mut combined = Vec::with_capacity(part1.len() + part2.len());
        combined.extend_from_slice(part1);
        combined.extend_from_slice(part2);
        combined
    };

    match *input.key {
        PublicKeyMaterial::Rsa { n, e } if input.sig_alg_oid == OID_RSASSA_PSS => {
            verify_rsa_pss(n, e, input.sig_alg_params, &message, input.signature)
        }
        PublicKeyMaterial::Rsa { n, e } => {
            let alg = match input.sig_alg_oid {
                OID_RSA_SHA256 => DigestAlg::Sha256,
                OID_RSA_SHA384 => DigestAlg::Sha384,
                OID_RSA_SHA512 => DigestAlg::Sha512,
                _ => input.digest_alg,
            };
            verify_rsa_pkcs1v15(n, e, alg, &message, input.signature)
        }
        PublicKeyMaterial::Ec { curve, point } => {
            let alg = match input.sig_alg_oid {
                OID_ECDSA_SHA256 => DigestAlg::Sha256,
                OID_ECDSA_SHA384 => DigestAlg::Sha384,
                OID_ECDSA_SHA512 => DigestAlg::Sha512,
                _ => input.digest_alg,
            };
            verify_ecdsa(curve, point, alg, &message, input.signature)
        }
    }
}

/// Cryptographically verifies CMS/PKCS#7 `SignedData` `messageDigest` against the PDF
/// `/ByteRange` slices and verifies the RSA (PKCS#1 v1.5 / RSASSA-PSS) or ECDSA signature.
#[must_use]
pub fn verify_cms_signature(cms_der: &[u8], part1: &[u8], part2: &[u8]) -> CmsVerifyOutcome {
    let Some((certs, si)) = parse_signed_data(cms_der) else {
        return CmsVerifyOutcome::Unverified;
    };
    let signer_cert = si
        .serial_hex
        .as_deref()
        .and_then(|s| certs.iter().find(|c| c.serial_hex.eq_ignore_ascii_case(s)))
        .or_else(|| {
            si.subject_key_id
                .and_then(|ski| certs.iter().find(|c| c.subject_key_id == Some(ski)))
        })
        .or_else(|| (certs.len() == 1).then(|| certs.first()).flatten());
    let Some(cert) = signer_cert else {
        return CmsVerifyOutcome::Unverified;
    };
    verify_cms_key_signature(
        &SignerCryptoInput {
            key: &cert.key,
            digest_alg: si.digest_alg,
            signed_attrs_raw: si.signed_attrs_raw,
            message_digest: si.message_digest,
            sig_alg_oid: si.sig_alg_oid,
            sig_alg_params: si.sig_alg_params,
            signature: si.signature,
        },
        part1,
        part2,
    )
}
