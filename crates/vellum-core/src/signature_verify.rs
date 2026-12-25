use serde::{Deserialize, Serialize};

use crate::cms_verify::{CmsVerifyOutcome, verify_cms_signature};
use crate::sha256::{Sha256, digest_hex};
use crate::signature_multi::{find_subslice, invalid_byte_range_info, reconcile_multi_signatures};
use crate::signature_scan::{skip_non_code, skip_stream_end};
use crate::x509::{X509CertificateInfo, evaluate_certificate_chain_at, extract_x509_from_pkcs7};

const MAX_SIGNATURES_PER_DOC: usize = 32;
const MAX_TOTAL_HASH_BYTES: usize = 64 * 1024 * 1024;
const SIG_DICT_SCAN_WINDOW: usize = 128 * 1024;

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
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfSignatureReport {
    pub has_signatures: bool,
    pub all_valid_structure: bool,
    pub all_cryptographically_verified: bool,
    pub signatures: Vec<PdfSignatureInfo>,
}

fn has_type_sig(dict_slice: &[u8]) -> bool {
    let mut from = 0;
    while let Some(pos) = find_subslice(dict_slice, b"/Type", from) {
        let mut i = pos + b"/Type".len();
        while i < dict_slice.len() && dict_slice[i].is_ascii_whitespace() {
            i += 1;
        }
        if dict_slice[i..].starts_with(b"/Sig") {
            let after = dict_slice.get(i + 4).copied();
            let is_boundary = after.is_none_or(|b| {
                b.is_ascii_whitespace() || matches!(b, b'/' | b'<' | b'>' | b'[' | b']')
            });
            if is_boundary {
                return true;
            }
        }
        from = pos + b"/Type".len();
    }
    false
}

/// Updates `dict_stack` with `<<`/`>>` tokens in `gap` while skipping binary
/// `stream ... endstream` payloads, `(...)` literal strings, and `%` comments.
fn advance_dict_stack(pdf: &[u8], from: usize, to: usize, stack: &mut Vec<usize>) {
    let mut i = from;
    while i < to {
        if let Some(next) = skip_non_code(pdf, i, to) {
            i = next;
        } else if pdf[i] == b's'
            && pdf[i..].starts_with(b"stream")
            && let Some(end) = skip_stream_end(pdf, i)
        {
            i = end;
        } else if pdf[i] == b'<' && i + 1 < to && pdf[i + 1] == b'<' {
            stack.push(i);
            i += 2;
        } else if pdf[i] == b'>' && i + 1 < to && pdf[i + 1] == b'>' {
            stack.pop();
            i += 2;
        } else {
            i += 1;
        }
    }
}

fn find_enclosing_sig_dict(pdf: &[u8], dict_start: usize, byte_range_pos: usize) -> Option<&[u8]> {
    let fwd_limit = (byte_range_pos + SIG_DICT_SCAN_WINDOW).min(pdf.len());
    let mut fwd_depth = 1usize;
    let mut j = dict_start + 2;
    let mut dict_end = None;
    while j < fwd_limit {
        if let Some(next) = skip_non_code(pdf, j, fwd_limit) {
            j = next;
        } else if pdf[j] == b'<' && j + 1 < fwd_limit && pdf[j + 1] == b'<' {
            fwd_depth += 1;
            j += 2;
        } else if pdf[j] == b'>' && j + 1 < fwd_limit && pdf[j + 1] == b'>' {
            fwd_depth -= 1;
            j += 2;
            if fwd_depth == 0 {
                dict_end = Some(j);
                break;
            }
        } else if pdf[j] == b'e' && pdf[j..].starts_with(b"endobj") {
            return None;
        } else {
            j += 1;
        }
    }
    let dict = &pdf[dict_start..dict_end?];
    find_subslice(dict, b"/Contents", 0)?;
    if has_type_sig(dict) || find_subslice(dict, b"/SubFilter", 0).is_some() {
        Some(dict)
    } else {
        None
    }
}

fn parse_byte_range(pdf: &[u8], after_key: usize) -> Option<[usize; 4]> {
    let mut i = after_key;
    while i < pdf.len() && pdf[i].is_ascii_whitespace() {
        i += 1;
    }
    if i >= pdf.len() || pdf[i] != b'[' {
        return None;
    }
    let close = find_subslice(pdf, b"]", i + 1)?;
    let inner = std::str::from_utf8(&pdf[i + 1..close]).ok()?;
    let nums: Vec<usize> = inner
        .split_ascii_whitespace()
        .map(str::parse::<usize>)
        .collect::<Result<Vec<_>, _>>()
        .ok()?;
    if nums.len() != 4 {
        return None;
    }
    Some([nums[0], nums[1], nums[2], nums[3]])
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

/// Inspects PDF `/ByteRange` and `/Contents` dictionaries, computes signed SHA-256 digests,
/// and performs CMS/PKCS#7 `messageDigest` + RSA/ECDSA cryptographic verification when available.
#[must_use]
pub fn verify_pdf_signatures(pdf_bytes: &[u8]) -> PdfSignatureReport {
    verify_pdf_signatures_with_options(pdf_bytes, &[], None)
}

fn resolve_signature_outcome(
    pkcs7: bool,
    covers_whole_document: bool,
    outcome: CmsVerifyOutcome,
) -> (&'static str, bool) {
    if !pkcs7 {
        return ("invalid_contents", false);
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
) -> (PdfSignatureInfo, CmsVerifyOutcome) {
    let (valid_byte_range, covers_whole_document) = validate_range(byte_range, pdf_bytes.len());
    if !valid_byte_range {
        return (
            invalid_byte_range_info(index, byte_range),
            CmsVerifyOutcome::Unverified,
        );
    }
    let [off1, len1, off2, len2] = byte_range;
    let range_bytes = len1.saturating_add(len2);
    if total_hashed_bytes.saturating_add(range_bytes) > MAX_TOTAL_HASH_BYTES {
        let mut info = invalid_byte_range_info(index, byte_range);
        info.valid_byte_range = true;
        info.covers_whole_document = covers_whole_document;
        info.status = "not_checked_limit_exceeded".to_string();
        return (info, CmsVerifyOutcome::Unverified);
    }
    *total_hashed_bytes = total_hashed_bytes.saturating_add(range_bytes);
    let (part1, part2) = (&pdf_bytes[off1..off1 + len1], &pdf_bytes[off2..off2 + len2]);
    let (has_pkcs7, contents_byte_length, cms_der) =
        decode_contents_hex(pdf_bytes, off1 + len1, off2);
    let mut hasher = Sha256::new();
    hasher.update(part1);
    hasher.update(part2);
    let digest_sha256 = Some(digest_hex(&hasher.finalize()));
    let outcome = if has_pkcs7 {
        verify_cms_signature(&cms_der, part1, part2)
    } else {
        CmsVerifyOutcome::Unverified
    };
    let (status, verified) = resolve_signature_outcome(has_pkcs7, covers_whole_document, outcome);
    let certs = if has_pkcs7 {
        extract_x509_from_pkcs7(&cms_der)
    } else {
        Vec::new()
    };
    let chain = evaluate_certificate_chain_at(
        &certs,
        trusted_root_fingerprints,
        pdf_bytes,
        &cms_der,
        now_utc,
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
            certificate: chain.certificates.into_iter().next(),
            chain_status: chain.chain_status,
            revocation_status: chain.revocation_status,
            ltv_enabled: chain.ltv.ltv_enabled,
        },
        outcome,
    )
}

/// Same as [`verify_pdf_signatures`] but accepts trusted root CA SHA-256 fingerprints
/// and an optional UTC timestamp (`YYMMDDHHMMSSZ` or `YYYYMMDDHHMMSSZ`) for expiry checks.
#[must_use]
pub fn verify_pdf_signatures_with_options(
    pdf_bytes: &[u8],
    trusted_root_fingerprints: &[&str],
    now_utc: Option<&str>,
) -> PdfSignatureReport {
    let mut signatures = Vec::new();
    let mut outcomes = Vec::new();
    let mut cursor = 0;
    let mut dict_stack: Vec<usize> = Vec::new();
    let mut total_hashed_bytes = 0usize;

    while let Some(pos) = find_subslice(pdf_bytes, b"/ByteRange", cursor) {
        advance_dict_stack(pdf_bytes, cursor, pos, &mut dict_stack);
        let after_key = pos + b"/ByteRange".len();
        cursor = after_key;
        if signatures.len() >= MAX_SIGNATURES_PER_DOC {
            break;
        }
        let Some(&dict_start) = dict_stack.last() else {
            continue;
        };
        let Some(byte_range) = parse_byte_range(pdf_bytes, after_key) else {
            continue;
        };
        if find_enclosing_sig_dict(pdf_bytes, dict_start, pos).is_none() {
            continue;
        }
        let (info, outcome) = build_signature_entry(
            signatures.len(),
            pdf_bytes,
            byte_range,
            trusted_root_fingerprints,
            now_utc,
            &mut total_hashed_bytes,
        );
        let hit_limit = info.status == "not_checked_limit_exceeded";
        outcomes.push(outcome);
        signatures.push(info);
        if hit_limit {
            break;
        }
    }

    reconcile_multi_signatures(pdf_bytes, &mut signatures, &outcomes);

    let has_signatures = !signatures.is_empty();
    let all_valid_structure = has_signatures
        && signatures
            .iter()
            .all(|s| s.status == "unverified" || s.status == "valid");
    let all_cryptographically_verified =
        has_signatures && signatures.iter().all(|s| s.cryptographically_verified);

    PdfSignatureReport {
        has_signatures,
        all_valid_structure,
        all_cryptographically_verified,
        signatures,
    }
}
