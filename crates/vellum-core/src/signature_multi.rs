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
#[path = "signature_xref_verify.rs"]
mod xref_verify;

use increment_parse::{
    DictEntries, collect_indirect_refs_in_body, entries_equal_except, get_entry, has_entry,
    parse_increment_objects, parse_top_level_dict_entries,
};
use xref_verify::{XrefVerifyStatus, verify_increment_xref_integrity};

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

fn is_sig_dict(entries: &DictEntries<'_>, has_stream: bool) -> bool {
    let obj_type = get_entry(entries, b"/Type");
    !has_stream
        && matches!(obj_type, Some(b"/Sig" | b"/DocTimeStamp"))
        && has_entry(entries, b"/ByteRange")
        && has_entry(entries, b"/Contents")
}

fn is_sig_widget(entries: &DictEntries<'_>, has_stream: bool) -> bool {
    // Reject signature widgets carrying custom /AP appearance streams that could mask content (#467).
    !has_stream
        && get_entry(entries, b"/Subtype") == Some(b"/Widget")
        && !has_entry(entries, b"/AP")
        && get_entry(entries, b"/FT") == Some(b"/Sig")
}

fn is_dss_or_vri(entries: &DictEntries<'_>, has_stream: bool) -> bool {
    let obj_type = get_entry(entries, b"/Type");
    !has_stream
        && matches!(obj_type, None | Some(b"/DSS"))
        && (has_entry(entries, b"/Certs")
            || has_entry(entries, b"/OCSPs")
            || has_entry(entries, b"/CRLs")
            || has_entry(entries, b"/VRI"))
}

fn is_allowed_catalog_update(prev_pdf: &[u8], obj_num: u32, entries: &DictEntries<'_>) -> bool {
    for forbidden in [b"/OpenAction".as_slice(), b"/JS", b"/JavaScript", b"/AA"] {
        if has_entry(entries, forbidden) {
            return false;
        }
    }
    let Some(prev_body) = find_latest_object_body(prev_pdf, obj_num) else {
        return false;
    };
    let Some((prev_entries, None)) = parse_top_level_dict_entries(prev_body) else {
        return false;
    };
    entries_equal_except(&prev_entries, entries, &[b"/DSS", b"/AcroForm", b"/Perms"])
}

fn is_allowed_page_update(prev_pdf: &[u8], obj_num: u32, entries: &DictEntries<'_>) -> bool {
    let Some(prev_body) = find_latest_object_body(prev_pdf, obj_num) else {
        return false;
    };
    let Some((prev_entries, None)) = parse_top_level_dict_entries(prev_body) else {
        return false;
    };
    entries_equal_except(&prev_entries, entries, &[b"/Annots"])
}

fn is_allowed_acroform_update(
    prev_pdf: &[u8],
    obj_num: u32,
    entries: &DictEntries<'_>,
    has_stream: bool,
) -> bool {
    if has_stream || !has_entry(entries, b"/Fields") {
        return false;
    }
    if has_entry(entries, b"/V") || has_entry(entries, b"/DV") || has_entry(entries, b"/RV") {
        return false;
    }
    if let Some(prev_body) = find_latest_object_body(prev_pdf, obj_num) {
        return parse_top_level_dict_entries(prev_body).is_some_and(
            |(prev_entries, prev_stream)| {
                prev_stream.is_none() && has_entry(&prev_entries, b"/Fields")
            },
        );
    }
    has_entry(entries, b"/SigFlags")
}

fn is_allowed_xref_stream(
    prev_pdf: &[u8],
    obj_num: u32,
    obj_abs_offset: usize,
    entries: &DictEntries<'_>,
    has_stream: bool,
    startxref_offsets: &HashSet<usize>,
) -> bool {
    // Reject spoofed /Type /XRef objects that overwrite existing objects or aren't at startxref (#642).
    has_stream
        && find_latest_object_body(prev_pdf, obj_num).is_none()
        && startxref_offsets.contains(&obj_abs_offset)
        && has_entry(entries, b"/Size")
        && has_entry(entries, b"/W")
        && has_entry(entries, b"/Root")
        && has_entry(entries, b"/Length")
}

fn collect_dss_stream_refs(objs: &[(u32, usize, &[u8])]) -> HashSet<u32> {
    let mut refs = HashSet::new();
    for &(_, _, body) in objs {
        if let Some((entries, stream_start)) = parse_top_level_dict_entries(body)
            && is_dss_or_vri(&entries, stream_start.is_some())
        {
            collect_indirect_refs_in_body(body, &mut refs);
        }
    }
    refs
}

fn is_allowed_dss_stream(
    prev_pdf: &[u8],
    obj_num: u32,
    body: &[u8],
    stream_start: usize,
    entries: &DictEntries<'_>,
    dss_refs: &HashSet<u32>,
) -> bool {
    // Never allow overwriting an existing object or unreferenced streams as LTV material (#467).
    if find_latest_object_body(prev_pdf, obj_num).is_some() || !dss_refs.contains(&obj_num) {
        return false;
    }
    if has_entry(entries, b"/Filter") {
        return false;
    }
    // Raw X.509 / OCSP / CRL DER objects begin with ASN.1 SEQUENCE tag (0x30).
    body.get(stream_start) == Some(&0x30)
}

fn is_allowed_sig_widget_update(prev_pdf: &[u8], obj_num: u32) -> bool {
    let Some(prev_body) = find_latest_object_body(prev_pdf, obj_num) else {
        return true;
    };
    parse_top_level_dict_entries(prev_body).is_some_and(|(prev_entries, prev_stream)| {
        prev_stream.is_none()
            && is_sig_widget(&prev_entries, false)
            && !has_entry(&prev_entries, b"/V")
    })
}

fn is_allowed_object(
    prev_pdf: &[u8],
    obj_num: u32,
    obj_abs_offset: usize,
    body: &[u8],
    dss_refs: &HashSet<u32>,
    startxref_offsets: &HashSet<usize>,
) -> bool {
    let Some((entries, stream_start)) = parse_top_level_dict_entries(body) else {
        return false;
    };
    let has_stream = stream_start.is_some();
    let obj_type = get_entry(&entries, b"/Type");
    if obj_type == Some(b"/Pages") {
        return false;
    }
    if obj_type == Some(b"/Catalog") {
        return !has_stream && is_allowed_catalog_update(prev_pdf, obj_num, &entries);
    }
    if obj_type == Some(b"/Page") {
        return !has_stream && is_allowed_page_update(prev_pdf, obj_num, &entries);
    }
    if obj_type == Some(b"/XRef") {
        return is_allowed_xref_stream(
            prev_pdf,
            obj_num,
            obj_abs_offset,
            &entries,
            has_stream,
            startxref_offsets,
        );
    }
    if is_sig_dict(&entries, has_stream) {
        return find_latest_object_body(prev_pdf, obj_num).is_none();
    }
    if is_sig_widget(&entries, has_stream) {
        return is_allowed_sig_widget_update(prev_pdf, obj_num);
    }
    if is_dss_or_vri(&entries, has_stream) {
        if let Some(prev_body) = find_latest_object_body(prev_pdf, obj_num) {
            let Some((prev_entries, None)) = parse_top_level_dict_entries(prev_body) else {
                return false;
            };
            return is_dss_or_vri(&prev_entries, false);
        }
        return true;
    }
    if is_allowed_acroform_update(prev_pdf, obj_num, &entries, has_stream) {
        return true;
    }
    stream_start
        .is_some_and(|ds| is_allowed_dss_stream(prev_pdf, obj_num, body, ds, &entries, dss_refs))
}

/// Object-level fail-closed allowlist for sequential PDF signature / DSS increments (#467, #592, #642, #956).
/// Distinguishes valid, tampered, and unverifiable compressed xref streams.
pub(crate) fn verify_signature_only_increment_against(
    prev_pdf: &[u8],
    gap: &[u8],
) -> XrefVerifyStatus {
    let Some(parsed) = parse_increment_objects(gap) else {
        return XrefVerifyStatus::Tampered;
    };
    if parsed.objects.is_empty() {
        return XrefVerifyStatus::Tampered;
    }
    let has_sig_or_dss = parsed.objects.iter().any(|(_, _, body)| {
        parse_top_level_dict_entries(body).is_some_and(|(entries, stream_start)| {
            let has_stream = stream_start.is_some();
            is_sig_dict(&entries, has_stream)
                || has_entry(&entries, b"/DSS")
                || is_dss_or_vri(&entries, has_stream)
        })
    });
    if !has_sig_or_dss {
        return XrefVerifyStatus::Tampered;
    }
    let dss_refs = collect_dss_stream_refs(&parsed.objects);
    let mut seen_new = HashSet::new();
    for &(obj_num, rel_offset, body) in &parsed.objects {
        let is_sig = parse_top_level_dict_entries(body)
            .is_some_and(|(entries, stream_start)| is_sig_dict(&entries, stream_start.is_some()));
        if !seen_new.insert(obj_num) && !is_sig {
            return XrefVerifyStatus::Tampered;
        }
        if !is_allowed_object(
            prev_pdf,
            obj_num,
            prev_pdf.len() + rel_offset,
            body,
            &dss_refs,
            &parsed.startxref_offsets,
        ) {
            return XrefVerifyStatus::Tampered;
        }
    }
    verify_increment_xref_integrity(prev_pdf, gap, &parsed)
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
    {
        match verify_signature_only_increment_against(
            &pdf_bytes[..last_end],
            &pdf_bytes[last_end..],
        ) {
            XrefVerifyStatus::Valid => {
                if outcomes.get(last_idx) == Some(&CmsVerifyOutcome::Verified) {
                    signatures[last_idx].status = "valid".to_string();
                    signatures[last_idx].cryptographically_verified = true;
                } else {
                    signatures[last_idx].status = "unverified".to_string();
                }
            }
            XrefVerifyStatus::Unverifiable => {
                signatures[last_idx].status = "unverifiable".to_string();
            }
            XrefVerifyStatus::Tampered => {}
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
        if cur_end < next_end && next_end <= pdf_bytes.len() && signatures[cur_i].has_pkcs7_payload
        {
            match verify_signature_only_increment_against(
                &pdf_bytes[..cur_end],
                &pdf_bytes[cur_end..next_end],
            ) {
                XrefVerifyStatus::Valid => {
                    if outcomes.get(cur_i) == Some(&CmsVerifyOutcome::Verified) {
                        signatures[cur_i].status = "valid".to_string();
                        signatures[cur_i].cryptographically_verified = true;
                    } else {
                        signatures[cur_i].status = "unverified".to_string();
                    }
                }
                XrefVerifyStatus::Unverifiable => {
                    signatures[cur_i].status = "unverifiable".to_string();
                }
                XrefVerifyStatus::Tampered => {}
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
