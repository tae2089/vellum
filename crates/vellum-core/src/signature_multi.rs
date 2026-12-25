use std::collections::HashSet;

use crate::cms_verify::CmsVerifyOutcome;
use crate::signature_verify::PdfSignatureInfo;

pub(crate) fn find_subslice(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if needle.is_empty() || from >= haystack.len() || haystack.len() - from < needle.len() {
        return None;
    }
    haystack[from..]
        .windows(needle.len())
        .position(|w| w == needle)
        .map(|pos| from + pos)
}

fn is_ws(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\r' | b'\n' | 0x0c | 0x00)
}

fn is_boundary(b: Option<u8>) -> bool {
    b.is_none_or(|c| is_ws(c) || matches!(c, b'/' | b'<' | b'>' | b'[' | b']' | b'(' | b')'))
}

fn has_pdf_token(slice: &[u8], token: &[u8]) -> bool {
    let mut from = 0;
    while let Some(pos) = find_subslice(slice, token, from) {
        if is_boundary(slice.get(pos + token.len()).copied()) {
            return true;
        }
        from = pos + token.len();
    }
    false
}

fn has_type_value(slice: &[u8], expected: &[u8]) -> bool {
    let mut from = 0;
    while let Some(pos) = find_subslice(slice, b"/Type", from) {
        let mut cur = pos + b"/Type".len();
        while cur < slice.len() && is_ws(slice[cur]) {
            cur += 1;
        }
        if slice[cur..].starts_with(expected)
            && is_boundary(slice.get(cur + expected.len()).copied())
        {
            return true;
        }
        from = pos + b"/Type".len();
    }
    false
}

fn extract_key_value_slice<'a>(dict: &'a [u8], key: &[u8]) -> Option<&'a [u8]> {
    let mut from = 0;
    while let Some(pos) = find_subslice(dict, key, from) {
        if !is_boundary(dict.get(pos + key.len()).copied()) {
            from = pos + key.len();
            continue;
        }
        let mut start = pos + key.len();
        while start < dict.len() && is_ws(dict[start]) {
            start += 1;
        }
        let mut end = start;
        if dict.get(start) == Some(&b'[') {
            let mut depth = 1usize;
            end += 1;
            while end < dict.len() && depth > 0 {
                if dict[end] == b'[' {
                    depth += 1;
                } else if dict[end] == b']' {
                    depth -= 1;
                }
                end += 1;
            }
        } else {
            if dict.get(end) == Some(&b'/') {
                end += 1;
            }
            while end < dict.len() && dict[end] != b'/' && !dict[end..].starts_with(b">>") {
                end += 1;
            }
        }
        let trimmed = dict[start..end].trim_ascii();
        return Some(trimmed);
    }
    None
}

fn parse_uint(bytes: &[u8], mut i: usize) -> Option<(u32, usize)> {
    let start = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == start {
        return None;
    }
    let val = std::str::from_utf8(&bytes[start..i])
        .ok()?
        .parse::<u32>()
        .ok()?;
    Some((val, i))
}

#[path = "signature_increment_parse.rs"]
mod increment_parse;

use increment_parse::{collect_indirect_refs_in_body, parse_increment_objects};

fn find_latest_object_body(prev_pdf: &[u8], obj_num: u32) -> Option<&[u8]> {
    let header = format!("{obj_num} 0 obj");
    let needle = header.as_bytes();
    let mut last = None;
    let mut from = 0;
    while let Some(pos) = find_subslice(prev_pdf, needle, from) {
        let prev_ok = pos == 0 || is_ws(prev_pdf[pos - 1]);
        let next_ok = is_boundary(prev_pdf.get(pos + needle.len()).copied());
        if prev_ok && next_ok {
            let start = pos + needle.len();
            if let Some(end) = find_subslice(prev_pdf, b"endobj", start) {
                last = Some(prev_pdf[start..end].trim_ascii());
            }
        }
        from = pos + needle.len();
    }
    last
}

fn is_sig_dict(body: &[u8]) -> bool {
    let has_stream = find_subslice(body, b"stream", 0).is_some();
    !has_stream
        && (has_type_value(body, b"/Sig") || has_type_value(body, b"/DocTimeStamp"))
        && has_pdf_token(body, b"/ByteRange")
        && has_pdf_token(body, b"/Contents")
}

fn is_sig_widget(body: &[u8]) -> bool {
    // Reject signature widgets carrying custom /AP appearance streams that could mask content (#467).
    find_subslice(body, b"stream", 0).is_none()
        && has_pdf_token(body, b"/Widget")
        && !has_pdf_token(body, b"/AP")
        && find_subslice(body, b"/FT", 0).is_some()
        && extract_key_value_slice(body, b"/FT") == Some(b"/Sig")
}

fn is_dss_or_vri(body: &[u8]) -> bool {
    find_subslice(body, b"stream", 0).is_none()
        && (has_pdf_token(body, b"/Certs")
            || has_pdf_token(body, b"/OCSPs")
            || has_pdf_token(body, b"/CRLs")
            || has_pdf_token(body, b"/VRI"))
}

fn is_allowed_catalog_update(prev_pdf: &[u8], obj_num: u32, body: &[u8]) -> bool {
    if find_subslice(body, b"stream", 0).is_some() {
        return false;
    }
    for forbidden in [b"/OpenAction".as_slice(), b"/JS", b"/JavaScript", b"/AA"] {
        if has_pdf_token(body, forbidden) {
            return false;
        }
    }
    if let Some(prev) = find_latest_object_body(prev_pdf, obj_num) {
        return extract_key_value_slice(prev, b"/Pages")
            == extract_key_value_slice(body, b"/Pages");
    }
    false
}

fn is_allowed_page_update(prev_pdf: &[u8], obj_num: u32, body: &[u8]) -> bool {
    if find_subslice(body, b"stream", 0).is_some() {
        return false;
    }
    let Some(prev) = find_latest_object_body(prev_pdf, obj_num) else {
        return false;
    };
    for key in [
        b"/Contents".as_slice(),
        b"/Resources",
        b"/MediaBox",
        b"/CropBox",
        b"/Rotate",
    ] {
        if extract_key_value_slice(prev, key) != extract_key_value_slice(body, key) {
            return false;
        }
    }
    true
}

fn is_allowed_acroform_update(prev_pdf: &[u8], obj_num: u32, body: &[u8]) -> bool {
    if find_subslice(body, b"stream", 0).is_some() || !has_pdf_token(body, b"/Fields") {
        return false;
    }
    if has_pdf_token(body, b"/V") || has_pdf_token(body, b"/DV") || has_pdf_token(body, b"/RV") {
        return false;
    }
    find_latest_object_body(prev_pdf, obj_num).is_some() || has_pdf_token(body, b"/SigFlags")
}

fn collect_dss_stream_refs(objs: &[(u32, &[u8])]) -> HashSet<u32> {
    let mut refs = HashSet::new();
    for &(_, body) in objs {
        if is_dss_or_vri(body) {
            collect_indirect_refs_in_body(body, &mut refs);
        }
    }
    refs
}

fn is_allowed_dss_stream(
    prev_pdf: &[u8],
    obj_num: u32,
    body: &[u8],
    dss_refs: &HashSet<u32>,
) -> bool {
    // Never allow overwriting an existing object or unreferenced streams as LTV material (#467).
    if find_latest_object_body(prev_pdf, obj_num).is_some() || !dss_refs.contains(&obj_num) {
        return false;
    }
    if has_pdf_token(body, b"/Filter") {
        return false;
    }
    let Some(sp) = find_subslice(body, b"stream", 0) else {
        return false;
    };
    let mut ds = sp + 6;
    if body.get(ds) == Some(&b'\r') {
        ds += 1;
    }
    if body.get(ds) == Some(&b'\n') {
        ds += 1;
    }
    // Raw X.509 / OCSP / CRL DER objects begin with ASN.1 SEQUENCE tag (0x30).
    body.get(ds) == Some(&0x30)
}

fn is_allowed_object(prev_pdf: &[u8], obj_num: u32, body: &[u8], dss_refs: &HashSet<u32>) -> bool {
    if is_sig_dict(body) || is_sig_widget(body) || is_dss_or_vri(body) {
        return true;
    }
    if has_type_value(body, b"/XRef") {
        return true;
    }
    if has_type_value(body, b"/Catalog") {
        return is_allowed_catalog_update(prev_pdf, obj_num, body);
    }
    if has_type_value(body, b"/Page") {
        return is_allowed_page_update(prev_pdf, obj_num, body);
    }
    if is_allowed_acroform_update(prev_pdf, obj_num, body) {
        return true;
    }
    is_allowed_dss_stream(prev_pdf, obj_num, body, dss_refs)
}

/// Object-level fail-closed allowlist for sequential PDF signature / DSS increments.
/// Permits standard `/Filter /Adobe.PPKLite` inside `/Type /Sig` dictionaries while
/// rejecting content stream edits, form `/V` modifications, and resource/page changes.
pub(crate) fn is_signature_only_increment_against(prev_pdf: &[u8], gap: &[u8]) -> bool {
    let Some(objs) = parse_increment_objects(gap) else {
        return false;
    };
    if objs.is_empty() {
        return false;
    }
    let has_sig_or_dss = objs
        .iter()
        .any(|(_, body)| is_sig_dict(body) || has_pdf_token(body, b"/DSS") || is_dss_or_vri(body));
    if !has_sig_or_dss {
        return false;
    }
    let dss_refs = collect_dss_stream_refs(&objs);
    let mut seen_new = HashSet::new();
    for &(obj_num, body) in &objs {
        if !seen_new.insert(obj_num) && !is_sig_dict(body) {
            return false;
        }
        if !is_allowed_object(prev_pdf, obj_num, body, &dss_refs) {
            return false;
        }
    }
    true
}

pub(crate) fn reconcile_multi_signatures(
    pdf_bytes: &[u8],
    signatures: &mut [PdfSignatureInfo],
    outcomes: &[CmsVerifyOutcome],
) {
    if signatures.is_empty() {
        return;
    }
    let mut order: Vec<usize> = (0..signatures.len()).collect();
    order.sort_by_key(|&i| signatures[i].byte_range[2] + signatures[i].byte_range[3]);
    let Some(&last_idx) = order.last() else {
        return;
    };
    // Allow trailing LTV /DSS-only increment after the final signature (#469).
    let last_end = signatures[last_idx].byte_range[2] + signatures[last_idx].byte_range[3];
    if signatures[last_idx].status == "modified_after_signing"
        && signatures[last_idx].has_pkcs7_payload
        && last_end < pdf_bytes.len()
        && is_signature_only_increment_against(&pdf_bytes[..last_end], &pdf_bytes[last_end..])
    {
        if outcomes.get(last_idx) == Some(&CmsVerifyOutcome::Verified) {
            signatures[last_idx].status = "valid".to_string();
            signatures[last_idx].cryptographically_verified = true;
        } else {
            signatures[last_idx].status = "unverified".to_string();
        }
    }
    if signatures.len() <= 1 {
        return;
    }
    if (!signatures[last_idx].covers_whole_document
        && signatures[last_idx].status == "modified_after_signing")
        || !signatures[last_idx].has_pkcs7_payload
    {
        return;
    }
    for pair in order.windows(2) {
        let cur_i = pair[0];
        let next_i = pair[1];
        if signatures[cur_i].status != "modified_after_signing" {
            continue;
        }
        let cur_end = signatures[cur_i].byte_range[2] + signatures[cur_i].byte_range[3];
        let next_end = signatures[next_i].byte_range[2] + signatures[next_i].byte_range[3];
        if cur_end < next_end
            && next_end <= pdf_bytes.len()
            && signatures[cur_i].has_pkcs7_payload
            && is_signature_only_increment_against(
                &pdf_bytes[..cur_end],
                &pdf_bytes[cur_end..next_end],
            )
        {
            if outcomes.get(cur_i) == Some(&CmsVerifyOutcome::Verified) {
                signatures[cur_i].status = "valid".to_string();
                signatures[cur_i].cryptographically_verified = true;
            } else {
                signatures[cur_i].status = "unverified".to_string();
            }
        }
    }
}

pub(crate) fn invalid_byte_range_info(index: usize, byte_range: [usize; 4]) -> PdfSignatureInfo {
    PdfSignatureInfo {
        index,
        byte_range,
        valid_byte_range: false,
        covers_whole_document: false,
        has_pkcs7_payload: false,
        contents_byte_length: 0,
        digest_sha256: None,
        status: "invalid_byte_range".to_string(),
        cryptographically_verified: false,
        certificate: None,
        chain_status: "no_certificate".to_string(),
        revocation_status: "not_checked".to_string(),
        ltv_enabled: false,
    }
}
