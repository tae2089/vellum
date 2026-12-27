use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use super::increment_parse::{DictEntries, get_entry, has_entry, skip_ws};
use super::{is_boundary, parse_uint};

/// Explicitly allowed and rejected post-signature incremental update categories (#1275).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IncrementChangeCategory {
    /// Long-term validation material (`/DSS`, `/VRI`, DSS-referenced raw DER streams).
    LtvDss,
    /// Subsequent `/Type /Sig` or `/Type /DocTimeStamp` dictionary, unsigned `/FT /Sig` widget,
    /// or non-script `/AcroForm` / `/Perms` linkage.
    SubsequentSignature,
    /// Non-signature AcroForm widget value update (`/Tx`, `/Btn`, `/Ch`). Visually affects page
    /// rendering and is always surfaced for explicit review rather than silently accepted.
    FormFill,
    /// Structural xref table or `/Type /XRef` stream placed at `startxref` with valid offsets.
    StructuralXref,
    /// Any object update outside the allowlist (fails closed; never marked normal).
    Unclassified,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IncrementPolicyOutcome {
    Allowed,
    VisualReviewRequired,
    Rejected,
    Indeterminate,
}

/// Structured post-signature increment decision attached to signature verification results.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IncrementClassification {
    pub outcome: IncrementPolicyOutcome,
    pub categories: Vec<IncrementChangeCategory>,
    pub affects_visual: bool,
    pub requires_review: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub compared_objects: usize,
    pub object_limit_exceeded: bool,
}

pub(super) fn push_unique_category(
    categories: &mut Vec<IncrementChangeCategory>,
    category: IncrementChangeCategory,
) {
    if !categories.contains(&category) {
        categories.push(category);
    }
}

pub(super) fn is_sig_dict(entries: &DictEntries<'_>, has_stream: bool) -> bool {
    let obj_type = get_entry(entries, b"/Type");
    !has_stream
        && matches!(obj_type, Some(b"/Sig" | b"/DocTimeStamp"))
        && has_entry(entries, b"/ByteRange")
        && has_entry(entries, b"/Contents")
}

pub(super) fn is_sig_widget(entries: &DictEntries<'_>, has_stream: bool) -> bool {
    // Reject signature widgets carrying custom /AP appearance streams that could mask content (#467).
    !has_stream
        && get_entry(entries, b"/Subtype") == Some(b"/Widget")
        && !has_entry(entries, b"/AP")
        && get_entry(entries, b"/FT") == Some(b"/Sig")
}

pub(super) fn is_non_sig_form_fill_widget(entries: &DictEntries<'_>, has_stream: bool) -> bool {
    if has_stream || get_entry(entries, b"/Subtype") != Some(b"/Widget") {
        return false;
    }
    if has_entry(entries, b"/AP")
        || has_entry(entries, b"/AA")
        || has_entry(entries, b"/JS")
        || has_entry(entries, b"/JavaScript")
        || has_entry(entries, b"/OpenAction")
    {
        return false;
    }
    matches!(get_entry(entries, b"/FT"), Some(b"/Tx" | b"/Btn" | b"/Ch"))
}

pub(super) fn is_dss_or_vri(entries: &DictEntries<'_>, has_stream: bool) -> bool {
    let obj_type = get_entry(entries, b"/Type");
    !has_stream
        && matches!(obj_type, None | Some(b"/DSS"))
        && (has_entry(entries, b"/Certs")
            || has_entry(entries, b"/OCSPs")
            || has_entry(entries, b"/CRLs")
            || has_entry(entries, b"/VRI"))
}

pub(super) fn rejected_classification(
    reason: &str,
    compared_objects: usize,
    affects_visual: bool,
) -> IncrementClassification {
    IncrementClassification {
        outcome: IncrementPolicyOutcome::Rejected,
        categories: vec![IncrementChangeCategory::Unclassified],
        affects_visual,
        requires_review: affects_visual,
        reason: Some(reason.to_string()),
        compared_objects,
        object_limit_exceeded: false,
    }
}

pub(super) fn indeterminate_classification(
    reason: &str,
    compared_objects: usize,
    object_limit_exceeded: bool,
) -> IncrementClassification {
    IncrementClassification {
        outcome: IncrementPolicyOutcome::Indeterminate,
        categories: Vec::new(),
        affects_visual: false,
        requires_review: true,
        reason: Some(reason.to_string()),
        compared_objects,
        object_limit_exceeded,
    }
}

pub(super) fn entries_equal_except(
    prev: &[(&[u8], &[u8])],
    cur: &[(&[u8], &[u8])],
    ignored: &[&[u8]],
) -> bool {
    if prev.len() > 32 || cur.len() > 32 {
        let prev_map: HashMap<&[u8], &[u8]> = prev
            .iter()
            .copied()
            .filter(|(k, _)| !ignored.contains(k))
            .collect();
        let cur_map: HashMap<&[u8], &[u8]> = cur
            .iter()
            .copied()
            .filter(|(k, _)| !ignored.contains(k))
            .collect();
        return prev_map == cur_map;
    }
    for &(k, v) in prev {
        if ignored.contains(&k) {
            continue;
        }
        if get_entry(cur, k) != Some(v) {
            return false;
        }
    }
    for &(k, v) in cur {
        if ignored.contains(&k) {
            continue;
        }
        if get_entry(prev, k) != Some(v) {
            return false;
        }
    }
    true
}

pub(super) fn collect_indirect_refs_in_body(body: &[u8], out: &mut HashSet<u32>) {
    let mut i = 0;
    while i < body.len() {
        if body[i].is_ascii_digit()
            && (i == 0 || !body[i - 1].is_ascii_alphanumeric())
            && let Some((num, i1)) = parse_uint(body, i)
        {
            let i2 = skip_ws(body, i1);
            if i2 > i1
                && let Some((_, i3)) = parse_uint(body, i2)
            {
                let i4 = skip_ws(body, i3);
                if i4 > i3 && body.get(i4) == Some(&b'R') && is_boundary(body.get(i4 + 1).copied())
                {
                    out.insert(num);
                    i = i4 + 1;
                    continue;
                }
            }
        }
        i += 1;
    }
}
