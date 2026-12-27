use std::collections::HashSet;

use crate::cms_verify::CmsVerifyOutcome;
use crate::signature_verify::PdfSignatureInfo;

pub const MAX_COMPARED_INCREMENT_OBJECTS: usize = 1_024;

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

#[path = "signature_increment_classify.rs"]
mod increment_classify;
#[path = "signature_increment_parse.rs"]
mod increment_parse;
#[path = "signature_increment_policy.rs"]
mod increment_policy;
#[path = "signature_prev_index.rs"]
mod prev_index;
#[path = "signature_xref_verify.rs"]
mod xref_verify;

use increment_classify::{ObjectClassification, classify_object, collect_dss_stream_refs};
use increment_parse::{
    ParseIncrementResult, parse_increment_objects_capped, parse_top_level_dict_entries,
};
pub use increment_policy::{
    IncrementChangeCategory, IncrementClassification, IncrementPolicyOutcome,
};
use increment_policy::{
    indeterminate_classification, is_sig_dict, push_unique_category, rejected_classification,
};
use prev_index::PrevObjectIndex;
use xref_verify::{XrefVerifyStatus, verify_increment_xref_integrity};

#[derive(Default)]
struct IncrementTally {
    categories: Vec<IncrementChangeCategory>,
    affects_visual: bool,
    has_form_fill: bool,
    has_sig_or_dss: bool,
}

fn finalize_increment_check(
    prev_pdf: &[u8],
    gap: &[u8],
    index: &PrevObjectIndex,
    parsed: &increment_parse::ParsedIncrement<'_>,
    tally: IncrementTally,
) -> (XrefVerifyStatus, IncrementClassification) {
    let compared = parsed.objects.len();
    if tally.has_form_fill {
        return (
            XrefVerifyStatus::Tampered,
            IncrementClassification {
                outcome: IncrementPolicyOutcome::VisualReviewRequired,
                categories: tally.categories,
                affects_visual: true,
                requires_review: true,
                reason: Some("form_fill_visual_change".to_string()),
                compared_objects: compared,
                object_limit_exceeded: false,
            },
        );
    }
    if !tally.has_sig_or_dss {
        return (
            XrefVerifyStatus::Tampered,
            rejected_classification("missing_sig_or_dss_anchor", compared, tally.affects_visual),
        );
    }
    let prev_root = index.last_trailer_root(prev_pdf);
    match verify_increment_xref_integrity(prev_pdf.len(), prev_root, gap, parsed) {
        XrefVerifyStatus::Valid => {
            let (outcome, requires_review, reason) = if tally.affects_visual {
                (
                    IncrementPolicyOutcome::VisualReviewRequired,
                    true,
                    Some("visual_annotation_link_review".to_string()),
                )
            } else {
                (IncrementPolicyOutcome::Allowed, false, None)
            };
            (
                XrefVerifyStatus::Valid,
                IncrementClassification {
                    outcome,
                    categories: tally.categories,
                    affects_visual: tally.affects_visual,
                    requires_review,
                    reason,
                    compared_objects: compared,
                    object_limit_exceeded: false,
                },
            )
        }
        XrefVerifyStatus::Unverifiable => (
            XrefVerifyStatus::Unverifiable,
            indeterminate_classification("unverifiable_xref_stream", compared, false),
        ),
        XrefVerifyStatus::Tampered => (
            XrefVerifyStatus::Tampered,
            rejected_classification("invalid_xref_integrity", compared, tally.affects_visual),
        ),
    }
}

fn verify_increment_with_index(
    prev_pdf: &[u8],
    gap: &[u8],
    index: &PrevObjectIndex,
    max_objects: usize,
) -> (XrefVerifyStatus, IncrementClassification) {
    let parsed = match parse_increment_objects_capped(gap, max_objects) {
        ParseIncrementResult::Parsed(p) => p,
        ParseIncrementResult::LimitExceeded(count) => {
            return (
                XrefVerifyStatus::Unverifiable,
                indeterminate_classification("object_limit_exceeded", count, true),
            );
        }
        ParseIncrementResult::Malformed => {
            return (
                XrefVerifyStatus::Tampered,
                rejected_classification("malformed_increment", 0, false),
            );
        }
    };
    if parsed.objects.is_empty() {
        return (
            XrefVerifyStatus::Tampered,
            rejected_classification("empty_increment", 0, false),
        );
    }
    let compared = parsed.objects.len();
    let dss_refs = collect_dss_stream_refs(&parsed.objects);
    let mut seen_new = HashSet::new();
    let mut tally = IncrementTally::default();
    for &(obj_num, rel_offset, body) in &parsed.objects {
        let is_sig = parse_top_level_dict_entries(body)
            .is_some_and(|(entries, stream_start)| is_sig_dict(&entries, stream_start.is_some()));
        if !seen_new.insert(obj_num) && !is_sig {
            return (
                XrefVerifyStatus::Tampered,
                rejected_classification("duplicate_object_update", compared, false),
            );
        }
        match classify_object(
            prev_pdf,
            index,
            obj_num,
            prev_pdf.len() + rel_offset,
            body,
            &dss_refs,
            &parsed.startxref_offsets,
        ) {
            ObjectClassification::Allowed {
                category,
                affects_visual: obj_visual,
            } => {
                if matches!(
                    category,
                    IncrementChangeCategory::LtvDss | IncrementChangeCategory::SubsequentSignature
                ) {
                    tally.has_sig_or_dss = true;
                }
                tally.affects_visual |= obj_visual;
                push_unique_category(&mut tally.categories, category);
            }
            ObjectClassification::FormFillReview => {
                tally.has_form_fill = true;
                tally.affects_visual = true;
                push_unique_category(&mut tally.categories, IncrementChangeCategory::FormFill);
            }
            ObjectClassification::Unclassified {
                affects_visual: obj_visual,
            } => {
                return (
                    XrefVerifyStatus::Tampered,
                    rejected_classification("unclassified_object_change", compared, obj_visual),
                );
            }
        }
    }
    finalize_increment_check(prev_pdf, gap, index, &parsed, tally)
}

/// Object-level fail-closed allowlist for sequential PDF signature / DSS increments (#467, #592, #642, #956, #1275, #1278).
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn verify_signature_only_increment_against(
    prev_pdf: &[u8],
    gap: &[u8],
) -> XrefVerifyStatus {
    let index = PrevObjectIndex::build_once(prev_pdf);
    verify_increment_with_index(prev_pdf, gap, &index, MAX_COMPARED_INCREMENT_OBJECTS).0
}

/// Test/benchmark helper returning `(classification, prev_bytes_scanned, indexed_objects)`.
#[must_use]
pub fn classify_signature_increment_with_limit(
    prev_pdf: &[u8],
    gap: &[u8],
    max_objects: usize,
) -> (IncrementClassification, usize, usize) {
    let index = PrevObjectIndex::build_once(prev_pdf);
    let (_, classification) = verify_increment_with_index(prev_pdf, gap, &index, max_objects);
    (classification, index.bytes_scanned, index.objects_indexed)
}

fn apply_increment_result(
    sig: &mut PdfSignatureInfo,
    outcome: Option<&CmsVerifyOutcome>,
    indeterminate_signer: bool,
    status: XrefVerifyStatus,
    classification: IncrementClassification,
) {
    match status {
        XrefVerifyStatus::Valid => {
            if indeterminate_signer {
                sig.status = "unverifiable".to_string();
                sig.cryptographically_verified = false;
            } else if outcome == Some(&CmsVerifyOutcome::Verified) {
                sig.status = "valid".to_string();
                sig.cryptographically_verified = true;
            } else {
                sig.status = "unverified".to_string();
            }
        }
        XrefVerifyStatus::Unverifiable => {
            sig.status = "unverifiable".to_string();
            sig.cryptographically_verified = false;
        }
        XrefVerifyStatus::Tampered => {}
    }
    sig.increment_classification = Some(classification);
}

pub(crate) fn reconcile_multi_signatures(
    pdf_bytes: &[u8],
    signatures: &mut [PdfSignatureInfo],
    outcomes: &[CmsVerifyOutcome],
    indeterminate_signers: &[bool],
) {
    if signatures.is_empty() {
        return;
    }
    let mut order: Vec<usize> = (0..signatures.len()).collect();
    order.sort_by_key(|&i| signatures[i].byte_range[2] + signatures[i].byte_range[3]);
    let Some(&last_idx) = order.last() else {
        return;
    };
    let mut prev_index = PrevObjectIndex::new();
    let last_end = signatures[last_idx].byte_range[2] + signatures[last_idx].byte_range[3];
    if signatures.len() > 1
        && (signatures[last_idx].covers_whole_document
            || signatures[last_idx].status != "modified_after_signing")
        && signatures[last_idx].has_pkcs7_payload
    {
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
            {
                prev_index.extend_to(pdf_bytes, cur_end);
                let (status, classification) = verify_increment_with_index(
                    &pdf_bytes[..cur_end],
                    &pdf_bytes[cur_end..next_end],
                    &prev_index,
                    MAX_COMPARED_INCREMENT_OBJECTS,
                );
                apply_increment_result(
                    &mut signatures[cur_i],
                    outcomes.get(cur_i),
                    indeterminate_signers.get(cur_i).copied().unwrap_or(false),
                    status,
                    classification,
                );
            }
        }
    }
    // Allow trailing LTV /DSS-only increment after the final signature (#469).
    if signatures[last_idx].status == "modified_after_signing"
        && signatures[last_idx].has_pkcs7_payload
        && last_end < pdf_bytes.len()
    {
        prev_index.extend_to(pdf_bytes, last_end);
        let (status, classification) = verify_increment_with_index(
            &pdf_bytes[..last_end],
            &pdf_bytes[last_end..],
            &prev_index,
            MAX_COMPARED_INCREMENT_OBJECTS,
        );
        apply_increment_result(
            &mut signatures[last_idx],
            outcomes.get(last_idx),
            indeterminate_signers
                .get(last_idx)
                .copied()
                .unwrap_or(false),
            status,
            classification,
        );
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
        increment_classification: None,
    }
}
