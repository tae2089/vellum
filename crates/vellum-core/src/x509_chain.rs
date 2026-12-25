use crate::x509::{
    CertificateChainReport, LtvStatus, OID_TIMESTAMP_TOKEN, X509CertificateInfo, contains_subslice,
    extract_cms_signer_serial,
};
use crate::x509_verify::verify_ordered_chain_crypto;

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

fn parse_indirect_ref(bytes: &[u8]) -> Option<(u32, u32)> {
    let text = std::str::from_utf8(bytes).ok()?;
    let mut parts = text.split_ascii_whitespace();
    let obj = parts.next()?.parse::<u32>().ok()?;
    let generation = parts.next()?.parse::<u32>().ok()?;
    if parts.next()? != "R" {
        return None;
    }
    Some((obj, generation))
}

fn object_body_for_ref(pdf_bytes: &[u8], obj: u32, generation: u32) -> Option<&[u8]> {
    let needle = format!("{obj} {generation} obj");
    let mut cursor = 0;
    while let Some(pos) = find_subslice(pdf_bytes, needle.as_bytes(), cursor) {
        let valid_prefix = pos == 0 || pdf_bytes[pos - 1].is_ascii_whitespace();
        let after = pos + needle.len();
        let valid_suffix = pdf_bytes.get(after).is_some_and(u8::is_ascii_whitespace);
        if valid_prefix && valid_suffix {
            let end = find_subslice(pdf_bytes, b"endobj", after)?;
            return Some(&pdf_bytes[after..end]);
        }
        cursor = after;
    }
    None
}

/// Checks for a real PDF catalog `/DSS <N> <G> R` pointing to an object with `/Certs`, `/OCSPs`, or `/CRLs`.
#[must_use]
pub fn has_catalog_dss(pdf_bytes: &[u8]) -> bool {
    let mut cursor = 0;
    while let Some(pos) = find_subslice(pdf_bytes, b"/Type", cursor) {
        let after_type = pos + 5;
        cursor = after_type;
        let mut i = after_type;
        while i < pdf_bytes.len() && pdf_bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if !pdf_bytes[i..].starts_with(b"/Catalog") {
            continue;
        }
        let dict_end = find_subslice(pdf_bytes, b">>", i).unwrap_or(pdf_bytes.len());
        let catalog_slice = &pdf_bytes[i..dict_end];
        let Some(dss_pos) = find_subslice(catalog_slice, b"/DSS", 0) else {
            continue;
        };
        let after_dss = &catalog_slice[dss_pos + 4..];
        let ref_end = after_dss
            .iter()
            .position(|b| matches!(b, b'/' | b'>' | b'<'))
            .unwrap_or(after_dss.len());
        if let Some((obj, generation)) = parse_indirect_ref(&after_dss[..ref_end])
            && let Some(body) = object_body_for_ref(pdf_bytes, obj, generation)
            && (contains_subslice(body, b"/Certs")
                || contains_subslice(body, b"/OCSPs")
                || contains_subslice(body, b"/CRLs"))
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
    let ordered = order_certificate_chain(certs, signer_serial.as_deref());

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
