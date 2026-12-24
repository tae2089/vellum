use std::fmt::Write;

use serde::{Deserialize, Serialize};

const OID_COMMON_NAME: &[u8] = &[0x55, 0x04, 0x03];
const OID_BASIC_CONSTRAINTS: &[u8] = &[0x55, 0x1D, 0x13];
const OID_TIMESTAMP_TOKEN: &[u8] = &[
    0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x09, 0x10, 0x02, 0x0E,
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct X509CertificateInfo {
    pub serial_hex: String,
    pub subject_cn: Option<String>,
    pub issuer_cn: Option<String>,
    pub not_before: Option<String>,
    pub not_after: Option<String>,
    pub self_signed: bool,
    pub is_ca: bool,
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

struct DerTlv<'a> {
    tag: u8,
    value: &'a [u8],
    rest: &'a [u8],
}

fn read_tlv(input: &[u8]) -> Option<DerTlv<'_>> {
    if input.len() < 2 {
        return None;
    }
    let tag = input[0];
    let len_byte = input[1];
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

fn bytes_to_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        let _ = write!(out, "{b:02x}");
    }
    out
}

fn contains_subslice(haystack: &[u8], needle: &[u8]) -> bool {
    !needle.is_empty() && haystack.windows(needle.len()).any(|w| w == needle)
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
            if attr_seq.tag != 0x30 {
                continue;
            }
            let Some(oid) = read_tlv(attr_seq.value) else {
                continue;
            };
            if oid.tag == 0x06 && oid.value == OID_COMMON_NAME {
                let Some(val) = read_tlv(oid.rest) else {
                    continue;
                };
                if let Ok(s) = std::str::from_utf8(val.value) {
                    return Some(s.to_string());
                }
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
    let nb = std::str::from_utf8(first.value)
        .ok()
        .map(ToString::to_string);
    let na = std::str::from_utf8(second.value)
        .ok()
        .map(ToString::to_string);
    (nb, na)
}

fn detect_basic_constraints_ca(tbs_rest: &[u8]) -> bool {
    if !contains_subslice(tbs_rest, OID_BASIC_CONSTRAINTS) {
        return false;
    }
    // Look for ASN.1 BOOLEAN TRUE (0x01 0x01 0xFF) following BasicConstraints OID.
    contains_subslice(tbs_rest, &[0x01, 0x01, 0xFF])
}

/// Parses an ASN.1 DER-encoded X.509 certificate into structured metadata.
#[must_use]
pub fn parse_x509_certificate(der: &[u8]) -> Option<X509CertificateInfo> {
    let cert_seq = read_tlv(der)?;
    if cert_seq.tag != 0x30 {
        return None;
    }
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
    if sig_alg.tag != 0x30 {
        return None;
    }
    let issuer = read_tlv(sig_alg.rest)?;
    if issuer.tag != 0x30 {
        return None;
    }
    let validity = read_tlv(issuer.rest)?;
    if validity.tag != 0x30 {
        return None;
    }
    let subject = read_tlv(validity.rest)?;
    if subject.tag != 0x30 {
        return None;
    }

    let subject_cn = extract_cn_from_name(subject.value);
    let issuer_cn = extract_cn_from_name(issuer.value);
    let (not_before, not_after) = parse_validity(validity.value);
    let self_signed = subject_cn.is_some() && subject_cn == issuer_cn;
    let is_ca = detect_basic_constraints_ca(subject.rest) || self_signed;

    Some(X509CertificateInfo {
        serial_hex: bytes_to_hex(serial.value),
        subject_cn,
        issuer_cn,
        not_before,
        not_after,
        self_signed,
        is_ca,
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
    // Check that TBSCertificate is followed by signatureAlgorithm SEQUENCE.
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

/// Extracts embedded X.509 certificates from a DER-encoded PKCS#7/CMS payload.
#[must_use]
pub fn extract_x509_from_pkcs7(cms_der: &[u8]) -> Vec<X509CertificateInfo> {
    let mut certs = Vec::new();
    scan_der_for_certs(cms_der, &mut certs, 0);
    certs
}

/// Evaluates CA trust-chain linkage, revocation status, and LTV readiness.
#[must_use]
pub fn evaluate_certificate_chain(
    certs: &[X509CertificateInfo],
    trusted_roots: &[&str],
    pdf_bytes: &[u8],
    cms_der: &[u8],
) -> CertificateChainReport {
    let has_dss = contains_subslice(pdf_bytes, b"/DSS");
    let has_timestamp_token = contains_subslice(cms_der, OID_TIMESTAMP_TOKEN)
        || contains_subslice(pdf_bytes, b"/DocTimeStamp");
    let ltv = LtvStatus {
        has_dss,
        has_timestamp_token,
        ltv_enabled: has_dss && has_timestamp_token,
    };

    if certs.is_empty() {
        return CertificateChainReport {
            certificates: Vec::new(),
            chain_status: "no_certificate".to_string(),
            revocation_status: "not_checked".to_string(),
            ltv,
        };
    }

    let mut linked = true;
    for pair in certs.windows(2) {
        if pair[0].issuer_cn != pair[1].subject_cn || !pair[1].is_ca {
            linked = false;
            break;
        }
    }

    let top = &certs[certs.len() - 1];
    let root_trusted = top
        .subject_cn
        .as_deref()
        .is_some_and(|cn| trusted_roots.contains(&cn));

    let chain_status = if !linked {
        "broken_chain"
    } else if root_trusted {
        "trusted_ca"
    } else if top.self_signed {
        "self_signed_untrusted"
    } else {
        "untrusted_root"
    };

    CertificateChainReport {
        certificates: certs.to_vec(),
        chain_status: chain_status.to_string(),
        revocation_status: "not_checked".to_string(),
        ltv,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tlv(tag: u8, value: &[u8]) -> Vec<u8> {
        let mut out = vec![tag];
        encode_der_len(value.len(), &mut out);
        out.extend_from_slice(value);
        out
    }

    fn rdn_cn(cn: &str) -> Vec<u8> {
        let oid = tlv(0x06, OID_COMMON_NAME);
        let val = tlv(0x0C, cn.as_bytes());
        let mut attr = oid;
        attr.extend_from_slice(&val);
        let set = tlv(0x31, &tlv(0x30, &attr));
        tlv(0x30, &set)
    }

    fn make_cert(serial: &[u8], issuer: &str, subject: &str, is_ca: bool) -> Vec<u8> {
        let mut tbs = Vec::new();
        tbs.extend_from_slice(&tlv(0x02, serial));
        tbs.extend_from_slice(&tlv(0x30, &[])); // sigAlg
        tbs.extend_from_slice(&rdn_cn(issuer));
        let mut validity = tlv(0x17, b"260101000000Z");
        validity.extend_from_slice(&tlv(0x17, b"300101000000Z"));
        tbs.extend_from_slice(&tlv(0x30, &validity));
        tbs.extend_from_slice(&rdn_cn(subject));
        if is_ca {
            let mut ext = tlv(0x06, OID_BASIC_CONSTRAINTS);
            ext.extend_from_slice(&tlv(0x01, &[0xFF]));
            tbs.extend_from_slice(&tlv(0xA3, &tlv(0x30, &ext)));
        }
        let mut cert_inner = tlv(0x30, &tbs);
        cert_inner.extend_from_slice(&tlv(0x30, &[])); // outer sigAlg
        tlv(0x30, &cert_inner)
    }

    #[test]
    fn parses_x509_and_evaluates_ca_chain_and_ltv() {
        let leaf = make_cert(&[0x01, 0xAB], "Vellum Root CA", "Alice Kim", false);
        let root = make_cert(&[0x00, 0x01], "Vellum Root CA", "Vellum Root CA", true);

        let parsed_leaf = parse_x509_certificate(&leaf).expect("leaf cert");
        assert_eq!(parsed_leaf.subject_cn.as_deref(), Some("Alice Kim"));
        assert_eq!(parsed_leaf.issuer_cn.as_deref(), Some("Vellum Root CA"));
        assert_eq!(parsed_leaf.serial_hex, "01ab");
        assert!(!parsed_leaf.self_signed);
        assert!(!parsed_leaf.is_ca);

        let mut cms_certs = leaf;
        cms_certs.extend_from_slice(&root);
        let cms = tlv(0x30, &tlv(0xA0, &cms_certs));
        let extracted = extract_x509_from_pkcs7(&cms);
        assert_eq!(extracted.len(), 2);

        let report = evaluate_certificate_chain(
            &extracted,
            &["Vellum Root CA"],
            b"%PDF-1.7 /DSS /DocTimeStamp",
            &cms,
        );
        assert_eq!(report.chain_status, "trusted_ca");
        assert!(report.ltv.ltv_enabled);
    }
}
