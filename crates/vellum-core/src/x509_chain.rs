use std::collections::BTreeMap;

use crate::pdf_redact_post::dict_scan::{get_dict_entry_value, parse_single_ref};
use crate::pdf_redact_post::stream_filters::decode_pdf_stream;
use crate::pdf_redact_post::unpack::parse_top_level_objects;
use crate::pdf_type3_redact::pdf_parse::latin1_to_string;
use crate::x509::{
    CertificateChainReport, LtvStatus, OID_TIMESTAMP_TOKEN, X509CertificateInfo, contains_subslice,
    extract_cms_signer_serial,
};
use crate::x509_verify::{extract_cms_cert_dns, verify_ordered_chain_crypto};

pub type Asn1DateTime = (u32, u8, u8, u8, u8, u8);

/// Parses X.509 `UTCTime` (`YYMMDDHHMMSSZ`) or `GeneralizedTime` (`YYYYMMDDHHMMSSZ`).
#[must_use]
pub fn parse_asn1_time(raw: &str) -> Option<Asn1DateTime> {
    let s = raw.trim().trim_end_matches('Z');
    let parse_two = |slice: &str| slice.parse::<u8>().ok();
    let (year, rest) = if s.len() == 12 {
        let yy = s[..2].parse::<u32>().ok()?;
        let full = if yy >= 50 { 1900 + yy } else { 2000 + yy };
        (full, &s[2..])
    } else if s.len() == 14 {
        (s[..4].parse::<u32>().ok()?, &s[4..])
    } else {
        return None;
    };
    let month = parse_two(&rest[0..2])?;
    let day = parse_two(&rest[2..4])?;
    let hour = parse_two(&rest[4..6])?;
    let minute = parse_two(&rest[6..8])?;
    let second = parse_two(&rest[8..10])?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    Some((year, month, day, hour, minute, second))
}

fn find_subslice(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if needle.is_empty() || from >= haystack.len() {
        return None;
    }
    haystack[from..]
        .windows(needle.len())
        .position(|w| w == needle)
        .map(|p| from + p)
}

fn collect_pdf_dicts_with_objstm(pdf_bytes: &[u8]) -> BTreeMap<u32, String> {
    let mut dicts = BTreeMap::new();
    for entry in parse_top_level_objects(pdf_bytes) {
        let obj_type = get_dict_entry_value(&entry.dict, "/Type");
        if obj_type.as_deref() == Some("/ObjStm")
            && let Some(raw) = entry.stream.as_deref()
            && let Some(count) =
                get_dict_entry_value(&entry.dict, "/N").and_then(|v| v.parse::<usize>().ok())
            && let Some(first) =
                get_dict_entry_value(&entry.dict, "/First").and_then(|v| v.parse::<usize>().ok())
            && count <= 4_096
            && let Some(inflated) = decode_pdf_stream(&entry.dict, raw, None, 4 * 1024 * 1024)
            && first <= inflated.len()
        {
            let header = latin1_to_string(&inflated[..first]);
            let nums: Vec<usize> = header
                .split_whitespace()
                .filter_map(|s| s.parse::<usize>().ok())
                .collect();
            if nums.len() >= count.saturating_mul(2) {
                let data = &inflated[first..];
                for i in 0..count {
                    let Ok(id) = u32::try_from(nums[i * 2]) else {
                        continue;
                    };
                    let start = nums[i * 2 + 1];
                    let end = if i + 1 < count {
                        nums[(i + 1) * 2 + 1]
                    } else {
                        data.len()
                    };
                    if id > 0 && start <= end && end <= data.len() {
                        dicts.insert(id, latin1_to_string(&data[start..end]));
                    }
                }
            }
        }
        dicts.insert(entry.obj_num, entry.dict);
    }
    dicts
}

/// Checks for a real PDF catalog `/DSS <N> <G> R` (or inline `/DSS <<...>>`) pointing to
/// a dictionary with `/Certs`, `/OCSPs`, or `/CRLs`, including nested Catalogs and `/ObjStm`.
#[must_use]
pub fn has_catalog_dss(pdf_bytes: &[u8]) -> bool {
    let dicts = collect_pdf_dicts_with_objstm(pdf_bytes);
    for dict in dicts.values() {
        if get_dict_entry_value(dict, "/Type").as_deref() != Some("/Catalog") {
            continue;
        }
        let Some(dss_val) = get_dict_entry_value(dict, "/DSS") else {
            continue;
        };
        let dss_dict = parse_single_ref(&dss_val)
            .and_then(|id| dicts.get(&id).map(String::as_str))
            .unwrap_or(dss_val.as_str());
        if get_dict_entry_value(dss_dict, "/Certs").is_some()
            || get_dict_entry_value(dss_dict, "/OCSPs").is_some()
            || get_dict_entry_value(dss_dict, "/CRLs").is_some()
        {
            return true;
        }
    }
    false
}

/// Checks for a real document timestamp (CMS timestamp token OID or `/Type /DocTimeStamp` sig dict).
#[must_use]
pub fn has_doc_timestamp(pdf_bytes: &[u8], cms_der: &[u8]) -> bool {
    if contains_subslice(cms_der, OID_TIMESTAMP_TOKEN) {
        return true;
    }
    let mut cursor = 0;
    while let Some(pos) = find_subslice(pdf_bytes, b"/DocTimeStamp", cursor) {
        cursor = pos + 13;
        let start = pos.saturating_sub(256);
        let end = (pos + 512).min(pdf_bytes.len());
        let window = &pdf_bytes[start..end];
        if contains_subslice(window, b"/Type")
            && contains_subslice(window, b"/ByteRange")
            && contains_subslice(window, b"/Contents")
        {
            return true;
        }
    }
    false
}

/// Orders certificates from leaf signer -> intermediate -> root regardless of CMS bag order.
#[must_use]
pub fn order_certificate_chain(
    certs: &[X509CertificateInfo],
    signer_serial_hex: Option<&str>,
) -> Vec<X509CertificateInfo> {
    if certs.len() <= 1 {
        return certs.to_vec();
    }
    let leaf_idx = signer_serial_hex
        .and_then(|serial| {
            certs
                .iter()
                .position(|c| c.serial_hex.eq_ignore_ascii_case(serial))
        })
        .or_else(|| certs.iter().position(|c| !c.is_ca))
        .unwrap_or(0);

    let mut ordered = Vec::with_capacity(certs.len());
    let mut used = vec![false; certs.len()];
    used[leaf_idx] = true;
    ordered.push(certs[leaf_idx].clone());

    while let Some(issuer_cn) = ordered.last().and_then(|c| c.issuer_cn.as_deref()) {
        let next_idx = certs
            .iter()
            .enumerate()
            .position(|(i, c)| !used[i] && c.is_ca && c.subject_cn.as_deref() == Some(issuer_cn));
        let Some(idx) = next_idx else {
            break;
        };
        used[idx] = true;
        ordered.push(certs[idx].clone());
    }
    ordered
}

fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

fn evaluate_validity_status(
    certs: &[X509CertificateInfo],
    now: Asn1DateTime,
) -> Option<&'static str> {
    for cert in certs {
        if let Some(nb) = cert.not_before.as_deref().and_then(parse_asn1_time)
            && now < nb
        {
            return Some("not_yet_valid");
        }
        if let Some(na) = cert.not_after.as_deref().and_then(parse_asn1_time)
            && now > na
        {
            return Some("expired");
        }
    }
    None
}

fn order_certificate_chain_with_cms(
    certs: &[X509CertificateInfo],
    signer_serial_hex: Option<&str>,
    cms_der: &[u8],
) -> Vec<X509CertificateInfo> {
    if certs.len() <= 1 || cms_der.is_empty() {
        return order_certificate_chain(certs, signer_serial_hex);
    }
    let raw_dns = extract_cms_cert_dns(cms_der);
    let find_dn = |fp: &str| {
        raw_dns
            .iter()
            .find(|(f, _, _)| f.eq_ignore_ascii_case(fp))
            .map(|(_, iss, subj)| (*iss, *subj))
    };
    let leaf_idx = signer_serial_hex
        .and_then(|serial| {
            certs
                .iter()
                .position(|c| c.serial_hex.eq_ignore_ascii_case(serial))
        })
        .or_else(|| certs.iter().position(|c| !c.is_ca))
        .unwrap_or(0);
    let mut ordered = Vec::with_capacity(certs.len());
    let mut used = vec![false; certs.len()];
    used[leaf_idx] = true;
    ordered.push(certs[leaf_idx].clone());
    while let Some(last) = ordered.last() {
        let next_idx = if let Some((issuer_der, _)) = find_dn(&last.fingerprint_sha256) {
            certs.iter().enumerate().position(|(i, c)| {
                !used[i]
                    && c.is_ca
                    && find_dn(&c.fingerprint_sha256).is_some_and(|(_, subj)| subj == issuer_der)
            })
        } else if let Some(issuer_cn) = last.issuer_cn.as_deref() {
            certs.iter().enumerate().position(|(i, c)| {
                !used[i] && c.is_ca && c.subject_cn.as_deref() == Some(issuer_cn)
            })
        } else {
            None
        };
        let Some(idx) = next_idx else {
            break;
        };
        used[idx] = true;
        ordered.push(certs[idx].clone());
    }
    ordered
}

/// Evaluates CA trust-chain linkage by SHA-256 fingerprint, validity window, and LTV readiness.
#[must_use]
pub fn evaluate_certificate_chain_at(
    certs: &[X509CertificateInfo],
    trusted_root_fingerprints: &[&str],
    pdf_bytes: &[u8],
    cms_der: &[u8],
    now_utc: Option<&str>,
) -> CertificateChainReport {
    let has_dss = has_catalog_dss(pdf_bytes);
    let has_timestamp_token = has_doc_timestamp(pdf_bytes, cms_der);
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

    let signer_serial = extract_cms_signer_serial(cms_der);
    let ordered = order_certificate_chain_with_cms(certs, signer_serial.as_deref(), cms_der);

    if let Some(now) = now_utc.and_then(parse_asn1_time)
        && let Some(time_status) = evaluate_validity_status(&ordered, now)
    {
        return CertificateChainReport {
            certificates: ordered,
            chain_status: time_status.to_string(),
            revocation_status: "not_checked".to_string(),
            ltv,
        };
    }

    // Verify linkage along the ordered signer chain; ignore unrelated extra certs in the CMS bag.
    let mut linked = !ordered.is_empty();
    for pair in ordered.windows(2) {
        if pair[0].issuer_cn != pair[1].subject_cn || !pair[1].is_ca {
            linked = false;
            break;
        }
    }
    if linked && ordered.len() >= 2 && !cms_der.is_empty() {
        linked = verify_ordered_chain_crypto(&ordered, cms_der);
    }

    let top = &ordered[ordered.len() - 1];
    // Trust roots strictly by SHA-256 certificate fingerprint (never by CN name alone).
    let root_trusted = !top.fingerprint_sha256.is_empty()
        && trusted_root_fingerprints
            .iter()
            .any(|fp| is_sha256_hex(fp) && fp.eq_ignore_ascii_case(&top.fingerprint_sha256));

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
        certificates: ordered,
        chain_status: chain_status.to_string(),
        revocation_status: "not_checked".to_string(),
        ltv,
    }
}

/// Evaluates CA trust-chain linkage, revocation status, and LTV readiness.
#[must_use]
pub fn evaluate_certificate_chain(
    certs: &[X509CertificateInfo],
    trusted_root_fingerprints: &[&str],
    pdf_bytes: &[u8],
    cms_der: &[u8],
) -> CertificateChainReport {
    evaluate_certificate_chain_at(certs, trusted_root_fingerprints, pdf_bytes, cms_der, None)
}
