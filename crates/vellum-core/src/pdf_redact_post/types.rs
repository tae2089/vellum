//! Request/report types and constructors for single-pass post-redaction scrubbing (#3968).

use serde::{Deserialize, Serialize};

use super::remaining_scan::RemainingLocation;
use super::verify_integrity::IntegrityReport;

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
#[allow(clippy::struct_excessive_bools)]
pub struct PostRedactRequest {
    pub scrub_side_copies: bool,
    pub preserve_metadata: bool,
    pub redacted_tokens: Vec<String>,
    pub scrub_annots: bool,
    pub redacted_field_names: Vec<String>,
    pub redacted_annot_names: Vec<String>,
    pub prune_unreachable_annots: bool,
    pub verify_integrity: bool,
    pub verify_terms: Vec<String>,
    pub ignore_stream_obj_nums: Vec<u32>,
    pub scan_remaining_locations: bool,
    pub exclude_remaining_terms: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PostRedactReport {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
    pub changed: bool,
    pub warnings: Vec<String>,
    pub scrubbed_thumb_count: usize,
    pub scrubbed_piece_info_count: usize,
    pub scrubbed_alt_count: usize,
    pub scrubbed_annot_objects: usize,
    pub removed_orphans: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub integrity: Option<IntegrityReport>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub remaining_locations: Vec<RemainingLocation>,
}

#[derive(Debug, Clone)]
pub struct PostRedactOutput {
    pub report: PostRedactReport,
    pub pdf_bytes: Vec<u8>,
}

fn report_with(
    ok: bool,
    error: Option<(&str, String)>,
    changed: bool,
    warnings: Vec<String>,
    integrity: Option<IntegrityReport>,
    remaining_locations: Vec<RemainingLocation>,
) -> PostRedactOutput {
    let (error_code, error_message) =
        error.map_or((None, None), |(c, m)| (Some(c.to_string()), Some(m)));
    PostRedactOutput {
        report: PostRedactReport {
            ok,
            error_code,
            error_message,
            changed,
            warnings,
            scrubbed_thumb_count: 0,
            scrubbed_piece_info_count: 0,
            scrubbed_alt_count: 0,
            scrubbed_annot_objects: 0,
            removed_orphans: 0,
            integrity,
            remaining_locations,
        },
        pdf_bytes: Vec::new(),
    }
}

pub(crate) fn error_output(code: &str, message: impl Into<String>) -> PostRedactOutput {
    report_with(
        false,
        Some((code, message.into())),
        false,
        Vec::new(),
        None,
        Vec::new(),
    )
}

pub(crate) fn unchanged_output(
    warnings: Vec<String>,
    integrity: Option<IntegrityReport>,
    remaining_locations: Vec<RemainingLocation>,
) -> PostRedactOutput {
    report_with(true, None, false, warnings, integrity, remaining_locations)
}
