use serde::{Deserialize, Serialize};

use crate::sha256::{Sha256, digest_hex};
use crate::x509::{X509CertificateInfo, evaluate_certificate_chain_at, extract_x509_from_pkcs7};

const MAX_SIGNATURES_PER_DOC: usize = 32;
const MAX_TOTAL_HASH_BYTES: usize = 64 * 1024 * 1024;
const SIG_DICT_SCAN_WINDOW: usize = 8 * 1024;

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

fn find_subslice(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if needle.is_empty() || from >= haystack.len() {
        return None;
    }
    haystack[from..]
        .windows(needle.len())
        .position(|w| w == needle)
        .map(|pos| from + pos)
}

fn rfind_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack.windows(needle.len()).rposition(|w| w == needle)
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

/// Checks whether a `/ByteRange` token sits inside a bounded PDF signature dictionary
/// containing `/Contents` and either `/Type /Sig` or `/SubFilter`.
fn is_in_signature_dict(pdf: &[u8], dict_start: usize, byte_range_pos: usize) -> bool {
    if byte_range_pos < dict_start || byte_range_pos - dict_start > SIG_DICT_SCAN_WINDOW {
        return false;
    }
    let fwd_end = (byte_range_pos + SIG_DICT_SCAN_WINDOW).min(pdf.len());
    let Some(close_rel) = find_subslice(&pdf[byte_range_pos..fwd_end], b">>", 0) else {
        return false;
    };
    let dict_end = byte_range_pos + close_rel + 2;
    let dict = &pdf[dict_start..dict_end];
    if find_subslice(dict, b"/Contents", 0).is_none() {
        return false;
    }
    has_type_sig(dict) || find_subslice(dict, b"/SubFilter", 0).is_some()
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
    let slice = &pdf[start..end];
    let Some(lt) = slice.iter().position(|b| *b == b'<') else {
        return (false, 0, Vec::new());
    };
    let Some(gt_rel) = slice[lt + 1..].iter().position(|b| *b == b'>') else {
        return (false, 0, Vec::new());
    };
    let hex_slice = &slice[lt + 1..lt + 1 + gt_rel];
    let nibbles: Vec<u8> = hex_slice
        .iter()
        .copied()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if nibbles.len() < 2 {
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

fn is_signature_only_increment(gap: &[u8]) -> bool {
    let has_sig_or_dss = find_subslice(gap, b"/Sig", 0).is_some()
        || find_subslice(gap, b"/DocTimeStamp", 0).is_some()
        || find_subslice(gap, b"/DSS", 0).is_some();
    if !has_sig_or_dss {
        return false;
    }
    // Reject obvious page content-stream mutations (BT ... Tj/TJ) inside incremental updates.
    let mut cursor = 0;
    while let Some(stream_pos) = find_subslice(gap, b"stream", cursor) {
        let end_pos = find_subslice(gap, b"endstream", stream_pos + 6).unwrap_or(gap.len());
        let body = &gap[stream_pos + 6..end_pos];
        if find_subslice(body, b"BT", 0).is_some()
            && (find_subslice(body, b"Tj", 0).is_some() || find_subslice(body, b"TJ", 0).is_some())
        {
            return false;
        }
        cursor = end_pos + 9;
    }
    true
}

/// Inspects PDF `/ByteRange` and `/Contents` dictionaries and computes signed SHA-256 digests.
///
/// Note: This does NOT perform cryptographic CMS/PKCS#7 signature verification, so
/// structurally intact signatures are reported as `"unverified"` with
/// `cryptographically_verified = false`.
#[must_use]
pub fn verify_pdf_signatures(pdf_bytes: &[u8]) -> PdfSignatureReport {
    verify_pdf_signatures_with_options(pdf_bytes, &[], None)
}

fn reconcile_multi_signatures(pdf_bytes: &[u8], signatures: &mut [PdfSignatureInfo]) {
    if signatures.len() <= 1 {
        return;
    }
    let mut order: Vec<usize> = (0..signatures.len()).collect();
    order.sort_by_key(|&i| signatures[i].byte_range[2] + signatures[i].byte_range[3]);
    let Some(&last_idx) = order.last() else {
        return;
    };
    if !signatures[last_idx].covers_whole_document || !signatures[last_idx].has_pkcs7_payload {
        return;
    }
    for pair in order.windows(2) {
        let cur_i = pair[0];
        let next_i = pair[1];
        let cur_end = signatures[cur_i].byte_range[2] + signatures[cur_i].byte_range[3];
        let next_end = signatures[next_i].byte_range[2] + signatures[next_i].byte_range[3];
        if cur_end < next_end
            && next_end <= pdf_bytes.len()
            && signatures[cur_i].has_pkcs7_payload
            && is_signature_only_increment(&pdf_bytes[cur_end..next_end])
        {
            signatures[cur_i].status = "unverified".to_string();
        }
    }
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
    let mut cursor = 0;
    let mut last_open: Option<usize> = None;
    let mut total_hashed_bytes = 0usize;

    while let Some(pos) = find_subslice(pdf_bytes, b"/ByteRange", cursor) {
        let gap = &pdf_bytes[cursor..pos];
        let open_rel = rfind_subslice(gap, b"<<");
        let close_rel = rfind_subslice(gap, b">>");
        if let Some(o) = open_rel {
            if close_rel.is_none_or(|c| o > c) {
                last_open = Some(cursor + o);
            } else {
                last_open = None;
            }
        } else if close_rel.is_some() {
            last_open = None;
        }
        let after_key = pos + b"/ByteRange".len();
        cursor = after_key;
        if signatures.len() >= MAX_SIGNATURES_PER_DOC {
            break;
        }
        let Some(dict_start) = last_open else {
            continue;
        };
        if !is_in_signature_dict(pdf_bytes, dict_start, pos) {
            continue;
        }
        let Some(byte_range) = parse_byte_range(pdf_bytes, after_key) else {
            continue;
        };
        let (valid_byte_range, covers_whole_document) = validate_range(byte_range, pdf_bytes.len());
        let (has_pkcs7_payload, contents_byte_length, digest_sha256, status, cms_der) =
            if valid_byte_range {
                let [off1, len1, off2, len2] = byte_range;
                let range_bytes = len1.saturating_add(len2);
                if total_hashed_bytes.saturating_add(range_bytes) > MAX_TOTAL_HASH_BYTES {
                    break;
                }
                total_hashed_bytes = total_hashed_bytes.saturating_add(range_bytes);
                let (pkcs7, len, der) = decode_contents_hex(pdf_bytes, off1 + len1, off2);
                let mut hasher = Sha256::new();
                hasher.update(&pdf_bytes[off1..off1 + len1]);
                hasher.update(&pdf_bytes[off2..off2 + len2]);
                let digest = digest_hex(&hasher.finalize());
                let status = if !pkcs7 {
                    "invalid_contents"
                } else if !covers_whole_document {
                    "modified_after_signing"
                } else {
                    "unverified"
                };
                (pkcs7, len, Some(digest), status.to_string(), der)
            } else {
                (false, 0, None, "invalid_byte_range".to_string(), Vec::new())
            };

        let certs = if has_pkcs7_payload {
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

        signatures.push(PdfSignatureInfo {
            index: signatures.len(),
            byte_range,
            valid_byte_range,
            covers_whole_document,
            has_pkcs7_payload,
            contents_byte_length,
            digest_sha256,
            status,
            cryptographically_verified: false,
            certificate: chain.certificates.into_iter().next(),
            chain_status: chain.chain_status,
            revocation_status: chain.revocation_status,
            ltv_enabled: chain.ltv.ltv_enabled,
        });
    }

    reconcile_multi_signatures(pdf_bytes, &mut signatures);

    let has_signatures = !signatures.is_empty();
    let all_valid_structure = has_signatures && signatures.iter().all(|s| s.status == "unverified");

    PdfSignatureReport {
        has_signatures,
        all_valid_structure,
        all_cryptographically_verified: false,
        signatures,
    }
}
