use std::collections::HashSet;

use serde::{Deserialize, Serialize};

#[path = "signature_signer.rs"]
mod signature_signer;

use crate::cms_verify::CmsVerifyOutcome;
use crate::sha256::{Sha256, digest_hex};
use crate::signature_multi::{find_subslice, invalid_byte_range_info, reconcile_multi_signatures};
use crate::signature_scan::{
    DictSpanCache, MAX_SIGNATURE_CANDIDATES, SignatureScanStats, advance_dict_stack_skipping,
    inspect_enclosing_sig_dict, parse_byte_range_bounded,
};
use crate::x509::X509CertificateInfo;
use signature_signer::{EvaluatedCms, evaluate_cms_unified};

pub use crate::signature_multi::{
    IncrementChangeCategory, IncrementClassification, IncrementPolicyOutcome,
    MAX_COMPARED_INCREMENT_OBJECTS, classify_signature_increment_with_limit,
};
pub use crate::signature_scan::SignatureScanStats as PdfSignatureScanStats;

const MAX_SIGNATURES_PER_DOC: usize = 32;
const MAX_TOTAL_HASH_BYTES: usize = 64 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(clippy::struct_excessive_bools)]
pub struct PdfSignatureInfo {
    pub index: usize,
    pub byte_range: [usize; 4],
    pub valid_byte_range: bool,
    pub covers_whole_document: bool,
    pub has_pkcs7_payload: bool,
    pub contents_byte_length: usize,
    pub digest_sha256: Option<String>,
    pub status: String,
    pub cryptographically_verified: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub certificate: Option<X509CertificateInfo>,
    pub chain_status: String,
    pub revocation_status: String,
    pub ltv_enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub increment_classification: Option<IncrementClassification>,
}

#[allow(clippy::trivially_copy_pass_by_ref)]
fn is_false(v: &bool) -> bool {
    !*v
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(clippy::struct_excessive_bools)]
pub struct PdfSignatureReport {
    pub has_signatures: bool,
    pub all_valid_structure: bool,
    pub all_cryptographically_verified: bool,
    pub signatures: Vec<PdfSignatureInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scan_status: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub scan_limit_exceeded: bool,
}

fn hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn decode_contents_hex(pdf: &[u8], start: usize, end: usize) -> (bool, usize, Vec<u8>) {
    let slice = pdf[start..end].trim_ascii();
    if slice.len() < 4 || !slice.starts_with(b"<") || !slice.ends_with(b">") {
        return (false, 0, Vec::new());
    }
    let hex_slice = &slice[1..slice.len() - 1];
    let mut nibbles = Vec::with_capacity(hex_slice.len());
    for &b in hex_slice {
        if b.is_ascii_whitespace() {
            continue;
        }
        if !b.is_ascii_hexdigit() {
            return (false, 0, Vec::new());
        }
        nibbles.push(b);
    }
    if nibbles.len() < 2 || nibbles.len() % 2 != 0 {
        return (false, 0, Vec::new());
    }
    let mut decoded = Vec::with_capacity(nibbles.len() / 2);
    for &[hi_b, lo_b] in nibbles.as_chunks::<2>().0 {
        match (hex_nibble(hi_b), hex_nibble(lo_b)) {
            (Some(hi), Some(lo)) => decoded.push((hi << 4) | lo),
            _ => return (false, 0, Vec::new()),
        }
    }
    let is_der_sequence = decoded.first().copied() == Some(0x30);
    let byte_len = decoded.len();
    (is_der_sequence, byte_len, decoded)
}

fn validate_range(byte_range: [usize; 4], total_len: usize) -> (bool, bool) {
    let [off1, len1, off2, len2] = byte_range;
    let Some(end1) = off1.checked_add(len1) else {
        return (false, false);
    };
    let Some(end2) = off2.checked_add(len2) else {
        return (false, false);
    };
    let valid = off1 == 0 && end1 <= off2 && end2 <= total_len && end1 < off2;
    let covers_whole = valid && end2 == total_len;
    (valid, covers_whole)
}

fn resolve_signature_outcome(
    pkcs7: bool,
    covers_whole_document: bool,
    outcome: CmsVerifyOutcome,
    indeterminate_signer: bool,
) -> (&'static str, bool) {
    if !pkcs7 {
        return ("invalid_contents", false);
    }
    if indeterminate_signer {
        return if covers_whole_document {
            ("unverifiable", false)
        } else {
            ("modified_after_signing", false)
        };
    }
    match outcome {
        CmsVerifyOutcome::DigestMismatch => ("invalid_digest", false),
        CmsVerifyOutcome::SignatureInvalid => ("invalid_signature", false),
        CmsVerifyOutcome::Verified => {
            if covers_whole_document {
                ("valid", true)
            } else {
                ("modified_after_signing", false)
            }
        }
        CmsVerifyOutcome::Unverified => {
            if covers_whole_document {
                ("unverified", false)
            } else {
                ("modified_after_signing", false)
            }
        }
    }
}

fn build_signature_entry(
    index: usize,
    pdf_bytes: &[u8],
    byte_range: [usize; 4],
    trusted_root_fingerprints: &[&str],
    now_utc: Option<&str>,
    total_hashed_bytes: &mut usize,
) -> (PdfSignatureInfo, CmsVerifyOutcome, bool) {
    let (valid_byte_range, covers_whole_document) = validate_range(byte_range, pdf_bytes.len());
    if !valid_byte_range {
        return (
            invalid_byte_range_info(index, byte_range),
            CmsVerifyOutcome::Unverified,
            false,
        );
    }
    let [off1, len1, off2, len2] = byte_range;
    let range_bytes = len1.saturating_add(len2);
    if total_hashed_bytes.saturating_add(range_bytes) > MAX_TOTAL_HASH_BYTES {
        let mut info = invalid_byte_range_info(index, byte_range);
        info.valid_byte_range = true;
        info.covers_whole_document = covers_whole_document;
        info.status = "not_checked_limit_exceeded".to_string();
        return (info, CmsVerifyOutcome::Unverified, false);
    }
    *total_hashed_bytes = total_hashed_bytes.saturating_add(range_bytes);
    let (part1, part2) = (&pdf_bytes[off1..off1 + len1], &pdf_bytes[off2..off2 + len2]);
    let (has_pkcs7, contents_byte_length, cms_der) =
        decode_contents_hex(pdf_bytes, off1 + len1, off2);
    let mut hasher = Sha256::new();
    hasher.update(part1);
    hasher.update(part2);
    let digest_sha256 = Some(digest_hex(&hasher.finalize()));
    let eval = if has_pkcs7 {
        evaluate_cms_unified(
            pdf_bytes,
            &cms_der,
            part1,
            part2,
            trusted_root_fingerprints,
            now_utc,
        )
    } else {
        EvaluatedCms {
            outcome: CmsVerifyOutcome::Unverified,
            indeterminate_signer: false,
            certificate: None,
            chain_status: "no_certificate".to_string(),
            revocation_status: "not_checked".to_string(),
            ltv_enabled: false,
        }
    };
    let (status, verified) = resolve_signature_outcome(
        has_pkcs7,
        covers_whole_document,
        eval.outcome,
        eval.indeterminate_signer,
    );
    (
        PdfSignatureInfo {
            index,
            byte_range,
            valid_byte_range: true,
            covers_whole_document,
            has_pkcs7_payload: has_pkcs7,
            contents_byte_length,
            digest_sha256,
            status: status.to_string(),
            cryptographically_verified: verified,
            certificate: eval.certificate,
            chain_status: eval.chain_status,
            revocation_status: eval.revocation_status,
            ltv_enabled: eval.ltv_enabled,
            increment_classification: None,
        },
        eval.outcome,
        eval.indeterminate_signer,
    )
}

/// Inspects PDF `/ByteRange` and `/Contents` dictionaries, computes signed SHA-256 digests,
/// and performs CMS/PKCS#7 `messageDigest` + RSA/ECDSA cryptographic verification when available.
#[must_use]
pub fn verify_pdf_signatures(pdf_bytes: &[u8]) -> PdfSignatureReport {
    verify_pdf_signatures_with_options(pdf_bytes, &[], None)
}

/// Same as [`verify_pdf_signatures`] but accepts trusted root CA SHA-256 fingerprints
/// and an optional UTC timestamp (`YYMMDDHHMMSSZ` or `YYYYMMDDHHMMSSZ`) for expiry checks.
#[must_use]
pub fn verify_pdf_signatures_with_options(
    pdf_bytes: &[u8],
    trusted_root_fingerprints: &[&str],
    now_utc: Option<&str>,
) -> PdfSignatureReport {
    verify_pdf_signatures_with_limit(
        pdf_bytes,
        trusted_root_fingerprints,
        now_utc,
        MAX_SIGNATURE_CANDIDATES,
    )
    .0
}

/// Test/benchmark helper returning both the verification report and candidate-scan telemetry.
#[must_use]
pub fn verify_pdf_signatures_with_limit(
    pdf_bytes: &[u8],
    trusted_root_fingerprints: &[&str],
    now_utc: Option<&str>,
    max_candidates: usize,
) -> (PdfSignatureReport, SignatureScanStats) {
    let mut signatures = Vec::new();
    let mut outcomes = Vec::new();
    let mut indeterminate_signers = Vec::new();
    let mut cursor = 0;
    let mut dict_stack: Vec<usize> = Vec::new();
    let mut cache = DictSpanCache::default();
    let mut emitted_sig_dicts: HashSet<usize> = HashSet::new();
    let mut stats = SignatureScanStats::default();
    let mut total_hashed_bytes = 0usize;

    while let Some(pos) = find_subslice(pdf_bytes, b"/ByteRange", cursor) {
        let advanced =
            advance_dict_stack_skipping(pdf_bytes, cursor, pos, &mut dict_stack, &mut cache);
        if advanced > pos {
            cursor = advanced;
            continue;
        }
        let after_key = pos + b"/ByteRange".len();
        cursor = after_key;
        if signatures.len() >= MAX_SIGNATURES_PER_DOC {
            break;
        }
        if stats.candidates_inspected >= max_candidates {
            stats.candidate_limit_exceeded = true;
            break;
        }
        stats.candidates_inspected = stats.candidates_inspected.saturating_add(1);
        let Some(&dict_start) = dict_stack.last() else {
            stats.candidates_rejected = stats.candidates_rejected.saturating_add(1);
            continue;
        };
        let Some(byte_range) = parse_byte_range_bounded(pdf_bytes, after_key) else {
            stats.candidates_rejected = stats.candidates_rejected.saturating_add(1);
            continue;
        };
        if inspect_enclosing_sig_dict(pdf_bytes, dict_start, pos, &mut cache, &mut stats).is_none()
        {
            stats.candidates_rejected = stats.candidates_rejected.saturating_add(1);
            continue;
        }
        if !emitted_sig_dicts.insert(dict_start) {
            stats.candidates_rejected = stats.candidates_rejected.saturating_add(1);
            continue;
        }
        let (info, outcome, indeterminate_signer) = build_signature_entry(
            signatures.len(),
            pdf_bytes,
            byte_range,
            trusted_root_fingerprints,
            now_utc,
            &mut total_hashed_bytes,
        );
        let hit_limit = info.status == "not_checked_limit_exceeded";
        outcomes.push(outcome);
        indeterminate_signers.push(indeterminate_signer);
        signatures.push(info);
        if hit_limit {
            break;
        }
    }

    reconcile_multi_signatures(
        pdf_bytes,
        &mut signatures,
        &outcomes,
        &indeterminate_signers,
    );

    let has_signatures = !signatures.is_empty();
    let all_valid_structure = !stats.candidate_limit_exceeded
        && has_signatures
        && signatures
            .iter()
            .all(|s| s.status == "unverified" || s.status == "valid");
    let all_cryptographically_verified = !stats.candidate_limit_exceeded
        && has_signatures
        && signatures.iter().all(|s| s.cryptographically_verified);
    let scan_status = stats
        .candidate_limit_exceeded
        .then(|| "indeterminate_limit_exceeded".to_string());

    (
        PdfSignatureReport {
            has_signatures,
            all_valid_structure,
            all_cryptographically_verified,
            signatures,
            scan_status,
            scan_limit_exceeded: stats.candidate_limit_exceeded,
        },
        stats,
    )
}
