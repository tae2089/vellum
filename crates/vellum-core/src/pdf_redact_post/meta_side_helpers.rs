//! Marked-content `/Alt`/`/ActualText` scrubbing and privacy-safe warning finalization.

use std::collections::{BTreeMap, BTreeSet};

use crate::pdf_type3_redact::pdf_parse::{find_subslice, latin1_to_string, string_to_latin1};
use crate::zlib_deflate::zlib_deflate;
use crate::zlib_inflate::zlib_inflate;

use super::dict_scan::{
    get_dict_entry_value, has_dict_key_recursive, parse_single_ref, scan_dict_spans,
    scan_pdf_references, strip_balanced_dict_entry,
};
use super::meta_scrub::SideScrubStats;
use super::text_scrub::{decode_pdf_metadata_string, find_token_spans_with_boundary};
use super::unpack::PdfObjEntry;

const MAX_XMP_INFLATE_BYTES: usize = 16 * 1024 * 1024;
const MAX_METADATA_GRAPH_VISITS: usize = 2048;
const RESIDUAL_NON_BODY_WARNING: &str =
    "Residual redacted bytes detected in non-body PDF structures.";

pub(crate) fn is_pdf_string_token(raw: &str) -> bool {
    let t = raw.trim();
    (t.starts_with('(') && t.ends_with(')'))
        || (t.starts_with('<') && !t.starts_with("<<") && t.ends_with('>'))
}

pub(crate) fn strip_alt_keys_if_matching(dict: &str, tokens: &[String]) -> (String, usize) {
    let mut out = dict.to_string();
    let mut removed = 0usize;
    for key in ["/Alt", "/ActualText", "/E"] {
        let Some(val) = get_dict_entry_value(&out, key) else {
            continue;
        };
        if !is_pdf_string_token(&val) {
            continue;
        }
        let decoded = decode_pdf_metadata_string(&val);
        let hit = tokens.iter().any(|t| {
            !find_token_spans_with_boundary(&decoded, t).is_empty()
                || !find_token_spans_with_boundary(&val, t).is_empty()
        });
        if !hit {
            continue;
        }
        let (next, rem) = strip_balanced_dict_entry(&out, key);
        out = next;
        removed += rem;
    }
    (out, removed)
}

pub(crate) fn scrub_marked_content_stream(
    dict: &str,
    stream: &[u8],
    tokens: &[String],
    warnings: &mut Vec<String>,
) -> Option<(Vec<u8>, usize)> {
    let is_flate =
        get_dict_entry_value(dict, "/Filter").is_some_and(|f| f.contains("/FlateDecode"));
    let raw = if is_flate {
        if let Ok(v) = zlib_inflate(stream, MAX_XMP_INFLATE_BYTES) {
            v
        } else {
            warnings.push(
                "Compressed content stream exceeded safety limit; manual review recommended."
                    .to_string(),
            );
            return None;
        }
    } else {
        stream.to_vec()
    };
    let text = latin1_to_string(&raw);
    if !text.contains("/Alt") && !text.contains("/ActualText") {
        return None;
    }
    let bytes = string_to_latin1(&text);
    let mut out = Vec::with_capacity(bytes.len());
    let mut cursor = 0usize;
    let mut scrubbed = 0usize;
    for span in scan_dict_spans(&text) {
        if span.decoded_key != "/Alt" && span.decoded_key != "/ActualText" {
            continue;
        }
        let val = latin1_to_string(&bytes[span.val_start..span.val_end])
            .trim()
            .to_string();
        if !is_pdf_string_token(&val) {
            continue;
        }
        let decoded = decode_pdf_metadata_string(&val);
        let hit = tokens.iter().any(|t| {
            !find_token_spans_with_boundary(&decoded, t).is_empty()
                || !find_token_spans_with_boundary(&val, t).is_empty()
        });
        if !hit || span.val_start < cursor {
            continue;
        }
        out.extend_from_slice(&bytes[cursor..span.val_start]);
        out.extend_from_slice(if val.starts_with('<') { b"<>" } else { b"()" });
        cursor = span.val_end;
        scrubbed += 1;
    }
    if scrubbed == 0 {
        return None;
    }
    out.extend_from_slice(&bytes[cursor..]);
    let kind = if is_flate {
        "compressed stream"
    } else {
        "content-stream marked content"
    };
    warnings.push(format!(
        "Scrubbed {scrubbed} marked-content Alt/ActualText entr{} inside {kind}.",
        if scrubbed == 1 { "y" } else { "ies" }
    ));
    Some((if is_flate { zlib_deflate(&out) } else { out }, scrubbed))
}

pub(crate) fn finalize_side_warnings(
    final_bytes: &[u8],
    tokens: &[String],
    stats: &mut SideScrubStats,
) {
    if stats.scrubbed_alt_count > 0 {
        stats.warnings.push(format!(
            "Scrubbed {} accessibility Alt/ActualText metadata entr{} matching redacted text.",
            stats.scrubbed_alt_count,
            if stats.scrubbed_alt_count == 1 {
                "y"
            } else {
                "ies"
            }
        ));
    }
    if tokens
        .iter()
        .any(|token| token.len() >= 3 && find_subslice(final_bytes, token.as_bytes(), 0).is_some())
    {
        stats.warnings.push(RESIDUAL_NON_BODY_WARNING.to_string());
    }
}

fn has_metadata_in_subgraph(start_id: u32, entries: &BTreeMap<u32, PdfObjEntry>) -> bool {
    let (mut stack, mut visited) = (vec![start_id], BTreeSet::new());
    while let Some(id) = stack.pop() {
        if !visited.insert(id) {
            continue;
        }
        if visited.len() > MAX_METADATA_GRAPH_VISITS {
            return true; // fail-closed: preserve when subgraph exceeds bound
        }
        if let Some(entry) = entries.get(&id) {
            if has_dict_key_recursive(&entry.dict, "/Metadata") {
                return true;
            }
            stack.extend(scan_pdf_references(&entry.dict));
        }
    }
    false
}

/// Returns true when an unused resource entry must be kept under `preserve_metadata` (#4038).
pub(crate) fn is_metadata_protected(
    cat: &str,
    raw_val: &str,
    entries: &BTreeMap<u32, PdfObjEntry>,
    preserve_metadata: bool,
) -> bool {
    preserve_metadata
        && cat != "/Pattern"
        && (has_dict_key_recursive(raw_val, "/Metadata")
            || parse_single_ref(raw_val).is_some_and(|id| has_metadata_in_subgraph(id, entries)))
}
