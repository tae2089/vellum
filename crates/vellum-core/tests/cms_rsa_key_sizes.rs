//! Verdicts for RSA key sizes, checked against signatures made by OpenSSL.
//!
//! Each fixture is a detached CMS signature over `part1part2`, made with
//! `openssl cms -sign -binary -outform DER` and a throwaway self-signed key.

use vellum_core::{CmsVerifyOutcome, verify_cms_signature};

const RSA_512: &[u8] = include_bytes!("fixtures/cms/rsa512-pkcs1-sha256.der");
const RSA_4096_PSS: &[u8] = include_bytes!("fixtures/cms/rsa4096-pss-sha512.der");
const RSA_4104: &[u8] = include_bytes!("fixtures/cms/rsa4104-pkcs1-sha256.der");

fn verdict(cms: &[u8]) -> CmsVerifyOutcome {
    verify_cms_signature(cms, b"part1", b"part2")
}

#[test]
fn verifies_rsa_keys_up_to_4096_bits_including_short_legacy_keys() {
    assert_eq!(verdict(RSA_512), CmsVerifyOutcome::Verified);
    assert_eq!(verdict(RSA_4096_PSS), CmsVerifyOutcome::Verified);
}

#[test]
fn rejects_corrupted_openssl_signatures() {
    for cms in [RSA_512, RSA_4096_PSS] {
        // The signature value is the last field of the structure.
        let mut corrupted = cms.to_vec();
        *corrupted.last_mut().expect("signature byte") ^= 1;
        assert_eq!(verdict(&corrupted), CmsVerifyOutcome::SignatureInvalid);
    }
}

#[test]
fn leaves_rsa_keys_over_4096_bits_unverified() {
    assert_eq!(verdict(RSA_4104), CmsVerifyOutcome::Unverified);
}
