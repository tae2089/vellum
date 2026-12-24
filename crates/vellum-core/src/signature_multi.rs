use crate::cms_verify::CmsVerifyOutcome;
use crate::signature_verify::PdfSignatureInfo;

pub(crate) fn find_subslice(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if needle.is_empty() || from >= haystack.len() {
        return None;
    }
    haystack[from..]
        .windows(needle.len())
        .position(|w| w == needle)
        .map(|pos| from + pos)
}

pub(crate) fn is_signature_only_increment(gap: &[u8]) -> bool {
    let has_sig_or_dss = find_subslice(gap, b"/Sig", 0).is_some()
        || find_subslice(gap, b"/DocTimeStamp", 0).is_some()
        || find_subslice(gap, b"/DSS", 0).is_some();
    if !has_sig_or_dss {
        return false;
    }
    // Fail-closed: reject increments that modify page structure or carry filtered streams
    // (e.g. FlateDecode content streams hiding PAY 100 -> PAY 999 edits).
    for forbidden in [
        b"/FlateDecode".as_slice(),
        b"/Filter".as_slice(),
        b"/Type /Page".as_slice(),
        b"/Type/Page".as_slice(),
        b"/MediaBox".as_slice(),
        b"/Resources".as_slice(),
    ] {
        if find_subslice(gap, forbidden, 0).is_some() {
            return false;
        }
    }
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

pub(crate) fn reconcile_multi_signatures(
    pdf_bytes: &[u8],
    signatures: &mut [PdfSignatureInfo],
    outcomes: &[CmsVerifyOutcome],
) {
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
        if signatures[cur_i].status != "modified_after_signing" {
            continue;
        }
        let cur_end = signatures[cur_i].byte_range[2] + signatures[cur_i].byte_range[3];
        let next_end = signatures[next_i].byte_range[2] + signatures[next_i].byte_range[3];
        if cur_end < next_end
            && next_end <= pdf_bytes.len()
            && signatures[cur_i].has_pkcs7_payload
            && is_signature_only_increment(&pdf_bytes[cur_end..next_end])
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
