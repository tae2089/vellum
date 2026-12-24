use serde::{Deserialize, Serialize};

use crate::sha256::{Sha256, digest_hex};
use crate::x509::{X509CertificateInfo, evaluate_certificate_chain, extract_x509_from_pkcs7};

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
/// Note: This performs structural and digest verification without X.509 CA chain checks.
#[must_use]
pub fn verify_pdf_signatures(pdf_bytes: &[u8]) -> PdfSignatureReport {
    let mut signatures = Vec::new();
    let mut cursor = 0;

    while let Some(pos) = find_subslice(pdf_bytes, b"/ByteRange", cursor) {
        let after_key = pos + b"/ByteRange".len();
        cursor = after_key;
        let Some(byte_range) = parse_byte_range(pdf_bytes, after_key) else {
            continue;
        };
        let (valid_byte_range, covers_whole_document) = validate_range(byte_range, pdf_bytes.len());
        let (has_pkcs7_payload, contents_byte_length, digest_sha256, status, cms_der) =
            if valid_byte_range {
                let [off1, len1, off2, len2] = byte_range;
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
                    "valid_structure"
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
            certificate: chain.certificates.into_iter().next(),
            chain_status: chain.chain_status,
            revocation_status: chain.revocation_status,
            ltv_enabled: chain.ltv.ltv_enabled,
        });
    }

    let has_signatures = !signatures.is_empty();
    let all_valid_structure =
        has_signatures && signatures.iter().all(|s| s.status == "valid_structure");

    PdfSignatureReport {
        has_signatures,
        all_valid_structure,
        signatures,
    }
}

#[cfg(test)]
mod tests {
    use std::fmt::Write;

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
    fn verifies_unsigned_valid_tampered_and_invalid_pdfs() {
        let unsigned = verify_pdf_signatures(b"%PDF-1.7\n%%EOF");
        assert!(!unsigned.has_signatures);
        assert!(!unsigned.all_valid_structure);

        let valid_bytes = build_signed_pdf("308006092a864886f70d010702", "");
        let valid = verify_pdf_signatures(&valid_bytes);
        assert!(valid.has_signatures);
        assert!(valid.all_valid_structure);
        assert_eq!(valid.signatures[0].status, "valid_structure");
        assert!(valid.signatures[0].digest_sha256.is_some());

        let tampered_bytes = build_signed_pdf("308006092a864886f70d010702", "\n%injected");
        let tampered = verify_pdf_signatures(&tampered_bytes);
        assert!(!tampered.all_valid_structure);
        assert_eq!(tampered.signatures[0].status, "modified_after_signing");

        let bad_br = verify_pdf_signatures(b"%PDF-1.7\n/ByteRange [0 10 12 9999]\n%%EOF");
        assert!(bad_br.has_signatures);
        assert!(!bad_br.all_valid_structure);
        assert_eq!(bad_br.signatures[0].status, "invalid_byte_range");
    }
}
