//! Non-body PDF side-copy scrubber (unconditional `/Info` & XMP `/Metadata` clearing by default,
//! non-mutating `/Outlines` warnings, `/Thumb`, `/PieceInfo`, `/Alt`/`/ActualText`/`/E`, and
//! marked-content streams) (#860, #966, #3957, #3965).

use std::collections::{BTreeMap, BTreeSet};

use crate::pdf_type3_redact::pdf_parse::{latin1_to_string, string_to_latin1};

use super::dict_scan::{
    dict_value_slice, get_dict_entry_value, has_dict_key_recursive, parse_single_ref,
    scan_dict_spans, scan_dict_spans_bytes, scan_pdf_references, strip_balanced_dict_entry,
};
use super::meta_side_helpers::{
    is_pdf_string_token, scrub_marked_content_stream, strip_alt_keys_if_matching,
};
use super::text_scrub::{decode_pdf_metadata_string, scrub_redacted_tokens_from_text};
use super::unpack::PdfObjEntry;

/// Keys whose value is a font program or glyph map stream (ISO 32000-1, 9.7.4.2 and 9.9).
const PROGRAM_KEYS: [&str; 4] = ["/FontFile", "/FontFile2", "/FontFile3", "/CIDToGIDMap"];

const OUTLINE_KEYS: &[&str] = &["/First", "/Last", "/Next", "/Prev", "/Parent", "/Kids"];
pub(crate) const CLEARED_INFO_WARNING: &str =
    "Cleared PDF document /Info metadata during redaction.";
pub(crate) const CLEARED_XMP_WARNING: &str = "Cleared PDF XMP /Metadata streams during redaction.";
pub(crate) const PRESERVED_METADATA_WARNING: &str = "Document metadata (/Info, XMP /Metadata) was preserved and may still contain redacted information.";
pub(crate) const BOOKMARK_REMAINING_WARNING: &str =
    "Redacted information may remain in PDF bookmarks (/Outlines).";

#[derive(Default)]
pub(crate) struct SideScrubStats {
    pub(crate) scrubbed_thumb_count: usize,
    pub(crate) scrubbed_piece_info_count: usize,
    pub(crate) scrubbed_alt_count: usize,
    pub(crate) changed: bool,
    pub(crate) warnings: Vec<String>,
}

fn collect_outline_ids(entries: &BTreeMap<u32, PdfObjEntry>, root_obj_num: u32) -> BTreeSet<u32> {
    let mut ids = BTreeSet::new();
    let catalog = entries.get(&root_obj_num).map_or("", |e| e.dict.as_str());
    let mut queue: Vec<u32> = get_dict_entry_value(catalog, "/Outlines")
        .and_then(|v| parse_single_ref(&v))
        .into_iter()
        .filter(|&n| n > 0)
        .collect();
    while let Some(id) = queue.pop() {
        if !ids.insert(id) {
            continue;
        }
        let Some(entry) = entries.get(&id) else {
            continue;
        };
        for span in scan_dict_spans(&entry.dict) {
            if OUTLINE_KEYS.contains(&span.decoded_key.as_str()) {
                for next in scan_pdf_references(&dict_value_slice(&entry.dict, &span)) {
                    if !ids.contains(&next) {
                        queue.push(next);
                    }
                }
            }
        }
    }
    for (&id, entry) in entries {
        if get_dict_entry_value(&entry.dict, "/Title").is_some_and(|v| is_pdf_string_token(&v))
            && ["/Parent", "/Next", "/Prev", "/Dest"]
                .iter()
                .any(|k| get_dict_entry_value(&entry.dict, k).is_some())
        {
            ids.insert(id);
        }
    }
    ids
}

fn collect_metadata_refs_recursive(bytes: &[u8], out: &mut BTreeSet<u32>) {
    for span in scan_dict_spans_bytes(bytes) {
        let val = &bytes[span.val_start..span.val_end];
        if span.decoded_key == "/Metadata" {
            let val_str = latin1_to_string(val);
            for id in scan_pdf_references(&val_str) {
                if id > 0 {
                    out.insert(id);
                }
            }
        } else if val.starts_with(b"<<") && val.ends_with(b">>") {
            collect_metadata_refs_recursive(val, out);
        }
    }
}

fn collect_xmp_ids(entries: &BTreeMap<u32, PdfObjEntry>, info_obj_num: u32) -> BTreeSet<u32> {
    let mut xmp = BTreeSet::new();
    for (&id, entry) in entries {
        if id == info_obj_num {
            continue;
        }
        collect_metadata_refs_recursive(&string_to_latin1(&entry.dict), &mut xmp);
        if get_dict_entry_value(&entry.dict, "/Type").as_deref() == Some("/Metadata") {
            xmp.insert(id);
        }
    }
    xmp.remove(&info_obj_num);
    xmp
}

fn collect_ref_counts(entries: &BTreeMap<u32, PdfObjEntry>) -> BTreeMap<u32, usize> {
    let mut counts = BTreeMap::new();
    for entry in entries.values() {
        for target in scan_pdf_references(&entry.dict) {
            *counts.entry(target).or_insert(0) += 1;
        }
    }
    counts
}

/// Collects the profile of an `/ICCBased` colour space array, also when it is the base of an
/// `/Indexed` or `/Pattern` space (ISO 32000-1, 8.6).
fn collect_icc_profile_refs(array: &[u8], out: &mut Vec<u32>) {
    let Some(items) = array.trim_ascii_start().strip_prefix(b"[") else {
        return;
    };
    let items = items.trim_ascii_start();
    if items.starts_with(b"/ICCBased") {
        out.extend(scan_pdf_references(&latin1_to_string(items)));
    } else if let Some(base) = items
        .strip_prefix(b"/Indexed")
        .or_else(|| items.strip_prefix(b"/Pattern"))
    {
        collect_icc_profile_refs(base, out);
    }
}

fn collect_program_refs(bytes: &[u8], out: &mut Vec<u32>) {
    collect_icc_profile_refs(bytes, out);
    for span in scan_dict_spans_bytes(bytes) {
        let val = &bytes[span.val_start..span.val_end];
        if PROGRAM_KEYS.contains(&span.decoded_key.as_str()) {
            out.extend(scan_pdf_references(&latin1_to_string(val)));
        } else if val.starts_with(b"<<") {
            collect_program_refs(val, out);
        } else {
            collect_icc_profile_refs(val, out);
        }
    }
}

/// Streams that hold font programs, glyph maps or colour profiles and nothing else. They have no
/// marked content, so reviewing them as page content only raises false warnings (#4544). A stream
/// that anything else refers to is still reviewed.
fn collect_program_ids(
    entries: &BTreeMap<u32, PdfObjEntry>,
    ref_counts: &BTreeMap<u32, usize>,
) -> BTreeSet<u32> {
    let mut refs = Vec::new();
    for entry in entries.values() {
        collect_program_refs(&string_to_latin1(&entry.dict), &mut refs);
    }
    let mut counts = BTreeMap::<u32, usize>::new();
    for id in refs {
        *counts.entry(id).or_insert(0) += 1;
    }
    counts
        .into_iter()
        .filter(|(id, count)| ref_counts.get(id) == Some(count))
        .map(|(id, _)| id)
        .collect()
}

fn outline_matches_tokens(
    dict: &str,
    tokens: &[String],
    raw_by_id: &BTreeMap<u32, String>,
) -> bool {
    if let Some(raw_title) = get_dict_entry_value(dict, "/Title") {
        let str_val = parse_single_ref(&raw_title)
            .and_then(|id| raw_by_id.get(&id).map(String::as_str))
            .unwrap_or(&raw_title);
        if is_pdf_string_token(str_val)
            && !scrub_redacted_tokens_from_text(&decode_pdf_metadata_string(str_val), tokens)
                .1
                .is_empty()
        {
            return true;
        }
    }
    if let Some(a_raw) = get_dict_entry_value(dict, "/A") {
        let a_text = parse_single_ref(&a_raw)
            .and_then(|id| raw_by_id.get(&id).map(String::as_str))
            .unwrap_or(&a_raw);
        if !scrub_redacted_tokens_from_text(&decode_pdf_metadata_string(a_text), tokens)
            .1
            .is_empty()
            || tokens
                .iter()
                .any(|t| t.chars().count() >= 2 && a_text.contains(t.as_str()))
        {
            return true;
        }
    }
    false
}

fn collect_info_blank_ids(
    info_dict: &str,
    raw_by_id: &BTreeMap<u32, String>,
    ref_counts: &BTreeMap<u32, usize>,
    blank_ids: &mut BTreeSet<u32>,
) {
    for span in scan_dict_spans(info_dict) {
        let raw_val = dict_value_slice(info_dict, &span);
        for id in scan_pdf_references(&raw_val) {
            if ref_counts.get(&id).copied().unwrap_or(0) <= 1
                && raw_by_id.get(&id).is_some_and(|v| is_pdf_string_token(v))
            {
                blank_ids.insert(id);
            }
        }
    }
}

struct SideScrubCtx<'a> {
    info_obj_num: u32,
    outline_ids: &'a BTreeSet<u32>,
    xmp_ids: &'a BTreeSet<u32>,
    program_ids: &'a BTreeSet<u32>,
    raw_by_id: &'a BTreeMap<u32, String>,
    ref_counts: &'a BTreeMap<u32, usize>,
    tokens: &'a [String],
    blank_ids: BTreeSet<u32>,
    cleared_info: bool,
    cleared_xmp: bool,
    bookmark_warning: bool,
}

fn scrub_single_side_entry(
    id: u32,
    entry: &mut PdfObjEntry,
    preserve_metadata: bool,
    ctx: &mut SideScrubCtx<'_>,
    stats: &mut SideScrubStats,
) {
    if !preserve_metadata && id == ctx.info_obj_num && !scan_dict_spans(&entry.dict).is_empty() {
        collect_info_blank_ids(
            &entry.dict,
            ctx.raw_by_id,
            ctx.ref_counts,
            &mut ctx.blank_ids,
        );
        entry.dict = "<< >>".to_string();
        stats.changed = true;
        ctx.cleared_info = true;
    }
    if !preserve_metadata {
        let (next, rem) = strip_balanced_dict_entry(&entry.dict, "/Metadata");
        if rem > 0 {
            entry.dict = next;
            stats.changed = true;
            ctx.cleared_xmp = true;
        }
        if ctx.xmp_ids.contains(&id) && (entry.dict.trim() != "<< >>" || entry.stream.is_some()) {
            entry.dict = "<< >>".to_string();
            entry.stream = None;
            stats.changed = true;
            ctx.cleared_xmp = true;
        }
    }
    if !ctx.tokens.is_empty()
        && !ctx.bookmark_warning
        && ctx.outline_ids.contains(&id)
        && outline_matches_tokens(&entry.dict, ctx.tokens, ctx.raw_by_id)
    {
        ctx.bookmark_warning = true;
    }
    for (key, is_thumb) in [("/Thumb", true), ("/PieceInfo", false)] {
        let (next, rem) = strip_balanced_dict_entry(&entry.dict, key);
        if rem > 0 {
            entry.dict = next;
            stats.changed = true;
            if is_thumb {
                stats.scrubbed_thumb_count += rem;
            } else {
                stats.scrubbed_piece_info_count += rem;
            }
        }
    }
    if !ctx.tokens.is_empty()
        && (has_dict_key_recursive(&entry.dict, "/Alt")
            || has_dict_key_recursive(&entry.dict, "/ActualText")
            || has_dict_key_recursive(&entry.dict, "/E"))
    {
        let (next, rem) = strip_alt_keys_if_matching(&entry.dict, ctx.tokens);
        if rem > 0 {
            entry.dict = next;
            stats.scrubbed_alt_count += rem;
            stats.changed = true;
        }
    }
    if !ctx.tokens.is_empty()
        && !ctx.xmp_ids.contains(&id)
        && !ctx.program_ids.contains(&id)
        && get_dict_entry_value(&entry.dict, "/Subtype").as_deref() != Some("/Image")
        && let Some(ref stm) = entry.stream
        && let Some((next_stm, rem, replace_filter)) =
            scrub_marked_content_stream(&entry.dict, stm, ctx.tokens, &mut stats.warnings)
    {
        entry.stream = Some(next_stm);
        if replace_filter {
            let next_dict = super::dict_scan::replace_dict_key_value(
                &entry.dict,
                "/Filter",
                Some("/FlateDecode"),
            );
            entry.dict = super::dict_scan::replace_dict_key_value(&next_dict, "/DecodeParms", None);
        }
        stats.scrubbed_alt_count += rem;
        stats.changed = true;
    }
}

pub(crate) fn scrub_side_copies_in_place(
    entries: &mut BTreeMap<u32, PdfObjEntry>,
    order: &[u32],
    root_obj_num: u32,
    info_obj_num: u32,
    tokens: &[String],
    preserve_metadata: bool,
) -> SideScrubStats {
    let mut stats = SideScrubStats::default();
    let outline_ids = collect_outline_ids(entries, root_obj_num);
    let xmp_ids = if preserve_metadata {
        BTreeSet::new()
    } else {
        collect_xmp_ids(entries, info_obj_num)
    };
    let ref_counts = collect_ref_counts(entries);
    let program_ids = collect_program_ids(entries, &ref_counts);
    let raw_by_id: BTreeMap<u32, String> = entries
        .iter()
        .filter(|(_, e)| e.stream.is_none())
        .map(|(&id, e)| (id, e.dict.trim().to_string()))
        .collect();
    if preserve_metadata {
        stats.warnings.push(PRESERVED_METADATA_WARNING.to_string());
    }
    let mut ctx = SideScrubCtx {
        info_obj_num,
        outline_ids: &outline_ids,
        xmp_ids: &xmp_ids,
        program_ids: &program_ids,
        raw_by_id: &raw_by_id,
        ref_counts: &ref_counts,
        tokens,
        blank_ids: BTreeSet::new(),
        cleared_info: false,
        cleared_xmp: false,
        bookmark_warning: false,
    };
    for &id in order {
        let Some(mut entry) = entries.get(&id).cloned() else {
            continue;
        };
        scrub_single_side_entry(id, &mut entry, preserve_metadata, &mut ctx, &mut stats);
        entries.insert(id, entry);
    }
    for id in ctx.blank_ids {
        if let Some(e) = entries.get_mut(&id) {
            e.dict = "()".to_string();
        }
    }
    if ctx.cleared_info {
        stats.warnings.push(CLEARED_INFO_WARNING.to_string());
    }
    if ctx.cleared_xmp {
        stats.warnings.push(CLEARED_XMP_WARNING.to_string());
    }
    if ctx.bookmark_warning {
        stats.warnings.push(BOOKMARK_REMAINING_WARNING.to_string());
    }
    stats
}
