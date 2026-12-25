use p256::ecdsa::{Signature as P256Sig, VerifyingKey as P256Key};
use p384::ecdsa::{Signature as P384Sig, VerifyingKey as P384Key};
use rsa::BigUint;
use rsa::RsaPublicKey;
use rsa::pkcs1v15::{Signature as RsaSig, VerifyingKey as RsaKey};
use sha2::{Digest, Sha256, Sha384, Sha512};
use signature::Verifier;
use signature::hazmat::PrehashVerifier;

use crate::cms_parse::{
    DigestAlg, EcCurve, OID_EC_PUBLIC_KEY, OID_ECDSA_SHA256, OID_ECDSA_SHA384, OID_ECDSA_SHA512,
    OID_RSA_ENC, OID_RSA_SHA256, OID_RSA_SHA384, OID_RSA_SHA512, PublicKeyMaterial,
    parse_signed_data,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CmsVerifyOutcome {
    Verified,
    DigestMismatch,
    SignatureInvalid,
    Unverified,
}

fn compute_range_digest(alg: DigestAlg, part1: &[u8], part2: &[u8]) -> Vec<u8> {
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

fn verify_rsa(n: &[u8], e: &[u8], alg: DigestAlg, message: &[u8], sig: &[u8]) -> CmsVerifyOutcome {
    let Ok(pk) = RsaPublicKey::new(BigUint::from_bytes_be(n), BigUint::from_bytes_be(e)) else {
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

fn verify_ecdsa(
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

fn resolve_ecdsa_digest(sig_alg_oid: &[u8], fallback: DigestAlg) -> DigestAlg {
    match sig_alg_oid {
        OID_ECDSA_SHA256 => DigestAlg::Sha256,
        OID_ECDSA_SHA384 => DigestAlg::Sha384,
        OID_ECDSA_SHA512 => DigestAlg::Sha512,
        _ => fallback,
    }
}

fn is_supported_sig_alg(oid: &[u8], key: &PublicKeyMaterial<'_>) -> bool {
    match key {
        PublicKeyMaterial::Rsa { .. } => matches!(
            oid,
            OID_RSA_ENC | OID_RSA_SHA256 | OID_RSA_SHA384 | OID_RSA_SHA512
        ),
        PublicKeyMaterial::Ec { .. } => matches!(
            oid,
            OID_EC_PUBLIC_KEY | OID_ECDSA_SHA256 | OID_ECDSA_SHA384 | OID_ECDSA_SHA512
        ),
    }
}

fn resolve_rsa_digest(sig_alg_oid: &[u8], fallback: DigestAlg) -> DigestAlg {
    match sig_alg_oid {
        OID_RSA_SHA256 => DigestAlg::Sha256,
        OID_RSA_SHA384 => DigestAlg::Sha384,
        OID_RSA_SHA512 => DigestAlg::Sha512,
        _ => fallback,
    }
}

/// Cryptographically verifies CMS/PKCS#7 `SignedData` `messageDigest` against the PDF
/// `/ByteRange` slices and verifies the RSA or ECDSA signature using the signer certificate.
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
            if certs.len() == 1 {
                certs.first()
            } else {
                None
            }
        });
    let Some(cert) = signer_cert else {
        return CmsVerifyOutcome::Unverified;
    };
    if !is_supported_sig_alg(si.sig_alg_oid, &cert.key) {
        return CmsVerifyOutcome::Unverified;
    }

    let message: Vec<u8> = if let Some(raw_attrs) = si.signed_attrs_raw {
        let Some(expected_digest) = si.message_digest else {
            return CmsVerifyOutcome::Unverified;
        };
        let actual_digest = compute_range_digest(si.digest_alg, part1, part2);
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

    match cert.key {
        PublicKeyMaterial::Rsa { n, e } => {
            let alg = resolve_rsa_digest(si.sig_alg_oid, si.digest_alg);
            verify_rsa(n, e, alg, &message, si.signature)
        }
        PublicKeyMaterial::Ec { curve, point } => {
            let alg = resolve_ecdsa_digest(si.sig_alg_oid, si.digest_alg);
            verify_ecdsa(curve, point, alg, &message, si.signature)
        }
    }
}
