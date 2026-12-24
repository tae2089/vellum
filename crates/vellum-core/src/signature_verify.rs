use serde::{Deserialize, Serialize};

use crate::sha256::{Sha256, digest_hex};
use crate::x509::{X509CertificateInfo, evaluate_certificate_chain, extract_x509_from_pkcs7};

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

/// Inspects PDF `/ByteRange` and `/Contents` dictionaries and computes signed SHA-256 digests.
///
/// Note: This does NOT perform cryptographic CMS/PKCS#7 signature verification, so
/// structurally intact signatures are reported as `"unverified"` with
/// `cryptographically_verified = false`.
#[must_use]
pub fn verify_pdf_signatures(pdf_bytes: &[u8]) -> PdfSignatureReport {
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
        let chain = evaluate_certificate_chain(&certs, &[], pdf_bytes, &cms_der);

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

    let has_signatures = !signatures.is_empty();
    let all_valid_structure = has_signatures && signatures.iter().all(|s| s.status == "unverified");

    PdfSignatureReport {
        has_signatures,
        all_valid_structure,
        all_cryptographically_verified: false,
        signatures,
    }
}

#[cfg(test)]
mod tests {
    use std::fmt::Write;
    use std::time::Instant;

    use super::*;

    fn build_signed_pdf(contents_hex: &str, trailing: &str) -> Vec<u8> {
        let prefix = "%PDF-1.7\n1 0 obj << /Type /Sig /ByteRange ";
        let mid = format!(" /Contents <{contents_hex}> >> endobj\n");
        let suffix = "%%EOF";
        let off1 = 0usize;
        let len1 = prefix.len() + 30 + " /Contents ".len();
        let contents_token_len = contents_hex.len() + 2;
        let off2 = len1 + contents_token_len;
        let len2 = " >> endobj\n".len() + suffix.len();
        let br_raw = format!("[{off1} {len1} {off2} {len2}]");
        let padded_br = format!("{br_raw:<30}");
        let mut doc = String::new();
        let _ = write!(doc, "{prefix}{padded_br}{mid}{suffix}{trailing}");
        doc.into_bytes()
    }

    #[test]
    fn verifies_unsigned_unverified_tampered_and_invalid_pdfs() {
        let unsigned = verify_pdf_signatures(b"%PDF-1.7\n%%EOF");
        assert!(!unsigned.has_signatures);
        assert!(!unsigned.all_valid_structure);
        assert!(!unsigned.all_cryptographically_verified);

        let valid_bytes = build_signed_pdf("308006092a864886f70d010702", "");
        let valid = verify_pdf_signatures(&valid_bytes);
        assert!(valid.has_signatures);
        assert!(valid.all_valid_structure);
        assert!(!valid.all_cryptographically_verified);
        assert_eq!(valid.signatures[0].status, "unverified");
        assert!(!valid.signatures[0].cryptographically_verified);
        assert!(valid.signatures[0].digest_sha256.is_some());

        let tampered_bytes = build_signed_pdf("308006092a864886f70d010702", "\n%injected");
        let tampered = verify_pdf_signatures(&tampered_bytes);
        assert!(!tampered.all_valid_structure);
        assert!(!tampered.all_cryptographically_verified);
        assert_eq!(tampered.signatures[0].status, "modified_after_signing");

        let bad_br = verify_pdf_signatures(
            b"%PDF-1.7\n<< /Type /Sig /ByteRange [0 10 12 9999] /Contents <30> >>\n%%EOF",
        );
        assert!(bad_br.has_signatures);
        assert!(!bad_br.all_valid_structure);
        assert_eq!(bad_br.signatures[0].status, "invalid_byte_range");
    }

    #[test]
    fn forged_keyless_signature_and_rewritten_range_stay_unverified() {
        let forged = build_signed_pdf("3000", "");
        let report = verify_pdf_signatures(&forged);
        assert_eq!(report.signatures.len(), 1);
        assert_eq!(report.signatures[0].status, "unverified");
        assert!(!report.signatures[0].cryptographically_verified);
        assert!(!report.all_cryptographically_verified);

        // Even if an attacker modifies content and rewrites ByteRange to cover EOF, it stays unverified.
        let rewritten = build_signed_pdf("3003020100", "");
        let rewritten_report = verify_pdf_signatures(&rewritten);
        assert_eq!(rewritten_report.signatures[0].status, "unverified");
        assert!(!rewritten_report.signatures[0].cryptographically_verified);
    }

    #[test]
    fn ignores_non_sig_byte_range_and_caps_repeated_signatures() {
        let mut fake = Vec::from(b"%PDF-1.7\n".as_slice());
        while fake.len() < 256 * 1024 {
            fake.extend_from_slice(b"/ByteRange [0 10 12 250000]\n");
        }
        let start = Instant::now();
        let report = verify_pdf_signatures(&fake);
        assert!(!report.has_signatures);
        assert!(start.elapsed().as_millis() < 500);

        let mut many_sigs = Vec::from(b"%PDF-1.7\n".as_slice());
        for _ in 0..80 {
            many_sigs
                .extend_from_slice(b"<< /Type /Sig /ByteRange [0 1 2 1] /Contents <3000> >>\n");
        }
        let capped = verify_pdf_signatures(&many_sigs);
        assert!(capped.signatures.len() <= MAX_SIGNATURES_PER_DOC);
    }
}
