use std::fmt::Write;

use serde::{Deserialize, Serialize};

use crate::sha256::{Sha256, digest_hex};

pub use crate::x509_chain::{
    evaluate_certificate_chain, evaluate_certificate_chain_at, has_catalog_dss, has_doc_timestamp,
    order_certificate_chain, parse_asn1_time,
};

const OID_COMMON_NAME: &[u8] = &[0x55, 0x04, 0x03];
const OID_BASIC_CONSTRAINTS: &[u8] = &[0x55, 0x1D, 0x13];
pub(crate) const OID_TIMESTAMP_TOKEN: &[u8] = &[
    0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x09, 0x10, 0x02, 0x0E,
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct X509CertificateInfo {
    pub serial_hex: String,
    #[serde(default)]
    pub fingerprint_sha256: String,
    pub subject_cn: Option<String>,
    pub issuer_cn: Option<String>,
    pub not_before: Option<String>,
    pub not_after: Option<String>,
    pub self_signed: bool,
    pub is_ca: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key_algorithm: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key_bits: Option<u32>,
    #[serde(default)]
    pub weak_key: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LtvStatus {
    pub has_dss: bool,
    pub has_timestamp_token: bool,
    pub ltv_enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CertificateChainReport {
    pub certificates: Vec<X509CertificateInfo>,
    pub chain_status: String,
    pub revocation_status: String,
    pub ltv: LtvStatus,
}

pub(crate) struct DerTlv<'a> {
    pub(crate) tag: u8,
    pub(crate) value: &'a [u8],
    pub(crate) rest: &'a [u8],
}

const MAX_BER_INDEFINITE_DEPTH: u8 = 32;

fn find_ber_eoc(input: &[u8], start: usize, depth: u8) -> Option<usize> {
    if depth >= MAX_BER_INDEFINITE_DEPTH {
        return None;
    }
    let mut cur = start;
    while cur + 1 < input.len() {
        if input[cur] == 0x00 && input[cur + 1] == 0x00 {
            return Some(cur);
        }
        let tlv = read_tlv_depth(&input[cur..], depth + 1)?;
        cur = input.len() - tlv.rest.len();
    }
    None
}

fn read_tlv_depth(input: &[u8], depth: u8) -> Option<DerTlv<'_>> {
    if input.len() < 2 {
        return None;
    }
    let tag = input[0];
    let len_byte = input[1];
    if len_byte == 0x80 {
        // X.690 §8.1.3.6: indefinite length is only valid for constructed encodings.
        if tag & 0x20 == 0 {
            return None;
        }
        let content_end = find_ber_eoc(input, 2, depth)?;
        return Some(DerTlv {
            tag,
            value: &input[2..content_end],
            rest: &input[content_end + 2..],
        });
    }
    let (len, header_len) = if len_byte & 0x80 == 0 {
        (usize::from(len_byte), 2)
    } else {
        let count = usize::from(len_byte & 0x7F);
        if count == 0 || count > 4 || input.len() < 2 + count {
            return None;
        }
        let mut len = 0usize;
        for &b in &input[2..2 + count] {
            len = (len << 8) | usize::from(b);
        }
        (len, 2 + count)
    };
    let end = header_len.checked_add(len)?;
    if end > input.len() {
        return None;
    }
    Some(DerTlv {
        tag,
        value: &input[header_len..end],
        rest: &input[end..],
    })
}

pub(crate) fn read_tlv(input: &[u8]) -> Option<DerTlv<'_>> {
    read_tlv_depth(input, 0)
}

pub(crate) fn bytes_to_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        let _ = write!(out, "{b:02x}");
    }
    out
}

pub(crate) fn contains_subslice(haystack: &[u8], needle: &[u8]) -> bool {
    !needle.is_empty() && haystack.windows(needle.len()).any(|w| w == needle)
}

fn decode_asn1_string(tag: u8, value: &[u8]) -> Option<String> {
    if tag == 0x1E {
        // BMPString: UCS-2 / UTF-16BE.
        if !value.len().is_multiple_of(2) {
            return None;
        }
        let units: Vec<u16> = value
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&[hi, lo]| u16::from_be_bytes([hi, lo]))
            .collect();
        return String::from_utf16(&units).ok();
    }
    std::str::from_utf8(value).ok().map(ToString::to_string)
}

fn extract_cn_from_name(name_der: &[u8]) -> Option<String> {
    let mut cur = name_der;
    while let Some(rdn_set) = read_tlv(cur) {
        cur = rdn_set.rest;
        if rdn_set.tag != 0x31 {
            continue;
        }
        let mut set_cur = rdn_set.value;
        while let Some(attr_seq) = read_tlv(set_cur) {
            set_cur = attr_seq.rest;
            let Some(oid) = (attr_seq.tag == 0x30)
                .then(|| read_tlv(attr_seq.value))
                .flatten()
            else {
                continue;
            };
            if oid.tag == 0x06
                && oid.value == OID_COMMON_NAME
                && let Some(val) = read_tlv(oid.rest)
                && let Some(s) = decode_asn1_string(val.tag, val.value)
            {
                return Some(s);
            }
        }
    }
    None
}

fn parse_validity(validity_der: &[u8]) -> (Option<String>, Option<String>) {
    let Some(first) = read_tlv(validity_der) else {
        return (None, None);
    };
    let Some(second) = read_tlv(first.rest) else {
        return (None, None);
    };
    (
        std::str::from_utf8(first.value).ok().map(String::from),
        std::str::from_utf8(second.value).ok().map(String::from),
    )
}

/// Strictly parses the X.509 v3 `[3]` Extensions -> `BasicConstraints` (`2.5.29.19`) -> `cA` boolean.
fn detect_basic_constraints_ca(tbs_rest: &[u8]) -> bool {
    let mut cur = tbs_rest;
    while let Some(item) = read_tlv(cur) {
        cur = item.rest;
        if item.tag != 0xA3 {
            continue;
        }
        let Some(exts_seq) = read_tlv(item.value).filter(|t| t.tag == 0x30) else {
            return false;
        };
        let mut ext_cur = exts_seq.value;
        while let Some(ext) = read_tlv(ext_cur) {
            ext_cur = ext.rest;
            let Some(oid) = (ext.tag == 0x30).then(|| read_tlv(ext.value)).flatten() else {
                continue;
            };
            if oid.tag != 0x06 || oid.value != OID_BASIC_CONSTRAINTS {
                continue;
            }
            let mut next = read_tlv(oid.rest);
            if let Some(ref c) = next
                && c.tag == 0x01
            {
                next = read_tlv(c.rest);
            }
            let Some(bc) = next
                .filter(|t| t.tag == 0x04)
                .and_then(|v| read_tlv(v.value))
                .filter(|t| t.tag == 0x30)
            else {
                return false;
            };
            return read_tlv(bc.value).is_some_and(|b| b.tag == 0x01 && b.value == [0xFF]);
        }
        return false;
    }
    false
}

use crate::cms_parse::extract_spki_key_info;

/// Parses an ASN.1 DER-encoded X.509 certificate into structured metadata.
#[must_use]
pub fn parse_x509_certificate(der: &[u8]) -> Option<X509CertificateInfo> {
    let cert_seq = read_tlv(der)?;
    if cert_seq.tag != 0x30 {
        return None;
    }
    let cert_len = der.len() - cert_seq.rest.len();
    let tbs = read_tlv(cert_seq.value)?;
    if tbs.tag != 0x30 {
        return None;
    }

    let mut cur = tbs.value;
    let first = read_tlv(cur)?;
    let serial = if first.tag == 0xA0 {
        cur = first.rest;
        read_tlv(cur)?
    } else {
        first
    };
    if serial.tag != 0x02 {
        return None;
    }

    let sig_alg = read_tlv(serial.rest)?;
    let issuer = read_tlv(sig_alg.rest)?;
    let validity = read_tlv(issuer.rest)?;
    let subject = read_tlv(validity.rest)?;
    if sig_alg.tag != 0x30 || issuer.tag != 0x30 || validity.tag != 0x30 || subject.tag != 0x30 {
        return None;
    }

    let subject_cn = extract_cn_from_name(subject.value);
    let issuer_cn = extract_cn_from_name(issuer.value);
    let (not_before, not_after) = parse_validity(validity.value);
    let self_signed = !subject.value.is_empty() && subject.value == issuer.value;
    let is_ca = detect_basic_constraints_ca(subject.rest);

    let (key_algorithm, key_bits, weak_key) = extract_spki_key_info(subject.rest);

    let mut hasher = Sha256::new();
    hasher.update(&der[..cert_len]);
    let fingerprint_sha256 = digest_hex(&hasher.finalize());

    Some(X509CertificateInfo {
        serial_hex: bytes_to_hex(serial.value),
        fingerprint_sha256,
        subject_cn,
        issuer_cn,
        not_before,
        not_after,
        self_signed,
        is_ca,
        key_algorithm,
        key_bits,
        weak_key,
    })
}

fn scan_der_for_certs(slice: &[u8], out: &mut Vec<X509CertificateInfo>, depth: u8) {
    if depth > 6 {
        return;
    }
    let mut cur = slice;
    while let Some(tlv) = read_tlv(cur) {
        cur = tlv.rest;
        if tlv.tag == 0x30
            && let Some(info) = parse_x509_from_inner_seq(tlv.value)
        {
            out.push(info);
            continue;
        }
        if tlv.tag & 0x20 != 0 {
            scan_der_for_certs(tlv.value, out, depth + 1);
        }
    }
}

fn parse_x509_from_inner_seq(cert_inner: &[u8]) -> Option<X509CertificateInfo> {
    let tbs = read_tlv(cert_inner)?;
    if tbs.tag != 0x30 {
        return None;
    }
    let sig_alg = read_tlv(tbs.rest)?;
    if sig_alg.tag != 0x30 {
        return None;
    }
    let mut wrapped = Vec::with_capacity(cert_inner.len() + 4);
    wrapped.push(0x30);
    encode_der_len(cert_inner.len(), &mut wrapped);
    wrapped.extend_from_slice(cert_inner);
    parse_x509_certificate(&wrapped)
}

fn encode_der_len(len: usize, out: &mut Vec<u8>) {
    if len < 128 {
        #[allow(clippy::cast_possible_truncation)]
        out.push(len as u8);
    } else if len <= 0xFF {
        out.push(0x81);
        #[allow(clippy::cast_possible_truncation)]
        out.push(len as u8);
    } else {
        out.push(0x82);
        #[allow(clippy::cast_possible_truncation)]
        out.push((len >> 8) as u8);
        #[allow(clippy::cast_possible_truncation)]
        out.push((len & 0xFF) as u8);
    }
}

/// Attempts to locate the signer's certificate serial hex from CMS `SignedData.signerInfos`.
#[must_use]
pub fn extract_cms_signer_serial(cms_der: &[u8]) -> Option<String> {
    let content_info = read_tlv(cms_der)?;
    if content_info.tag != 0x30 {
        return None;
    }
    let content_oid = read_tlv(content_info.value)?;
    let explicit_signed = read_tlv(content_oid.rest)?;
    if explicit_signed.tag != 0xA0 {
        return None;
    }
    let signed_data = read_tlv(explicit_signed.value)?;
    if signed_data.tag != 0x30 {
        return None;
    }
    let mut cur = signed_data.value;
    let mut last_set: Option<&[u8]> = None;
    while let Some(field) = read_tlv(cur) {
        cur = field.rest;
        if field.tag == 0x31 {
            last_set = Some(field.value);
        }
    }
    let signer_info = read_tlv(last_set?)?;
    if signer_info.tag != 0x30 {
        return None;
    }
    let version = read_tlv(signer_info.value)?;
    if version.tag != 0x02 {
        return None;
    }
    let sid = read_tlv(version.rest)?;
    if sid.tag != 0x30 {
        return None;
    }
    let issuer = read_tlv(sid.value)?;
    let serial = read_tlv(issuer.rest)?;
    if serial.tag == 0x02 {
        Some(bytes_to_hex(serial.value))
    } else {
        None
    }
}

/// Extracts embedded X.509 certificates from a DER-encoded PKCS#7/CMS payload.
#[must_use]
pub fn extract_x509_from_pkcs7(cms_der: &[u8]) -> Vec<X509CertificateInfo> {
    let mut certs = Vec::new();
    scan_der_for_certs(cms_der, &mut certs, 0);
    certs
}
