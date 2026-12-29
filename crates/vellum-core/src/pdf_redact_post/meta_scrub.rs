//! Non-body PDF side-copy scrubber (`/Info`, XMP `/Metadata`, `/Outlines`, `/Thumb`,
//! `/PieceInfo`, `/Alt`/`/ActualText`/`/E`, and marked-content streams) (#860, #966, #3957).

use std::collections::{BTreeMap, BTreeSet};

use crate::pdf_type3_redact::pdf_parse::{latin1_to_string, string_to_latin1};

use super::dict_scan::{
    dict_value_slice, get_dict_entry_value, parse_single_ref, scan_dict_spans, scan_pdf_references,
    strip_balanced_dict_entry,
};
use super::meta_side_helpers::{
    is_pdf_string_token, scrub_marked_content_stream, scrub_xmp_stream, strip_alt_keys_if_matching,
};
use super::text_scrub::{
    decode_pdf_metadata_string, encode_pdf_unicode_string, scrub_redacted_tokens_from_text,
};
use super::unpack::PdfObjEntry;

const SKIP_INFO_KEYS: &[&str] = &["/CreationDate", "/ModDate", "/Trapped"];
const OUTLINE_KEYS: &[&str] = &["/First", "/Last", "/Next", "/Prev", "/Parent", "/Kids"];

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

fn collect_xmp_ids(
    entries: &BTreeMap<u32, PdfObjEntry>,
    root_obj_num: u32,
    info_obj_num: u32,
) -> BTreeSet<u32> {
    let mut xmp = BTreeSet::new();
    let catalog = entries.get(&root_obj_num).map_or("", |e| e.dict.as_str());
    if let Some(m_ref) =
        get_dict_entry_value(catalog, "/Metadata").and_then(|v| parse_single_ref(&v))
        && m_ref > 0
    {
        xmp.insert(m_ref);
    }
    for (&id, entry) in entries {
        if id != info_obj_num
            && get_dict_entry_value(&entry.dict, "/Type").as_deref() == Some("/Metadata")
            && get_dict_entry_value(&entry.dict, "/Subtype").as_deref() == Some("/XML")
        {
            xmp.insert(id);
        }
    }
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

struct FieldScrubCtx<'a> {
    tokens: &'a [String],
    raw_by_id: &'a BTreeMap<u32, String>,
    ref_counts: &'a BTreeMap<u32, usize>,
    blank_ids: &'a mut BTreeSet<u32>,
    stats: &'a mut SideScrubStats,
}

fn scrub_dict_string_fields(
    dict: &str,
    label: &str,
    only_key: Option<&str>,
    ctx: &mut FieldScrubCtx<'_>,
) -> String {
    let spans = scan_dict_spans(dict);
    let mut bytes = string_to_latin1(dict);
    for span in spans.into_iter().rev() {
        if only_key.is_some_and(|k| span.decoded_key != k)
            || SKIP_INFO_KEYS.contains(&span.decoded_key.as_str())
        {
            continue;
        }
        let raw_val = latin1_to_string(&bytes[span.val_start..span.val_end])
            .trim()
            .to_string();
        let ref_id = parse_single_ref(&raw_val);
        let str_val = ref_id.map_or(raw_val.as_str(), |id| {
            ctx.raw_by_id.get(&id).map_or("", String::as_str)
        });
        if !is_pdf_string_token(str_val) {
            continue;
        }
        let (next_txt, hits) =
            scrub_redacted_tokens_from_text(&decode_pdf_metadata_string(str_val), ctx.tokens);
        if hits.is_empty() {
            continue;
        }
        let encoded = string_to_latin1(&encode_pdf_unicode_string(&next_txt));
        bytes.splice(span.val_start..span.val_end, encoded);
        if let Some(id) = ref_id
            && ctx.ref_counts.get(&id).copied().unwrap_or(0) <= 1
        {
            ctx.blank_ids.insert(id);
        }
        ctx.stats.changed = true;
        ctx.stats.warnings.push(format!(
            "Scrubbed redacted text \"{}\" from PDF {label}.",
            hits[0]
        ));
    }
    latin1_to_string(&bytes)
}

fn strip_outline_action_if_matching(dict: &str, ctx: &mut FieldScrubCtx<'_>) -> String {
    let Some(a_raw) = get_dict_entry_value(dict, "/A") else {
        return dict.to_string();
    };
    let a_text = parse_single_ref(&a_raw)
        .and_then(|id| ctx.raw_by_id.get(&id).map(String::as_str))
        .unwrap_or(&a_raw);
    let hit = !scrub_redacted_tokens_from_text(&decode_pdf_metadata_string(a_text), ctx.tokens)
        .1
        .is_empty()
        || ctx
            .tokens
            .iter()
            .any(|t| t.chars().count() >= 2 && a_text.contains(t.as_str()));
    if !hit {
        return dict.to_string();
    }
    ctx.stats.changed = true;
    ctx.stats
        .warnings
        .push("Scrubbed matching action from PDF bookmarks (/Outlines).".to_string());
    strip_balanced_dict_entry(dict, "/A").0
}

pub(crate) fn scrub_side_copies_in_place(
    entries: &mut BTreeMap<u32, PdfObjEntry>,
    order: &[u32],
    root_obj_num: u32,
    info_obj_num: u32,
    tokens: &[String],
) -> SideScrubStats {
    let mut stats = SideScrubStats::default();
    let outline_ids = collect_outline_ids(entries, root_obj_num);
    let xmp_ids = collect_xmp_ids(entries, root_obj_num, info_obj_num);
    let ref_counts = collect_ref_counts(entries);
    let raw_by_id: BTreeMap<u32, String> = entries
        .iter()
        .filter(|(_, e)| e.stream.is_none())
        .map(|(&id, e)| (id, e.dict.trim().to_string()))
        .collect();
    let mut blank_ids = BTreeSet::new();

    for &id in order {
        let Some(mut entry) = entries.get(&id).cloned() else {
            continue;
        };
        if !tokens.is_empty() && id == info_obj_num {
            let mut ctx = FieldScrubCtx {
                tokens,
                raw_by_id: &raw_by_id,
                ref_counts: &ref_counts,
                blank_ids: &mut blank_ids,
                stats: &mut stats,
            };
            entry.dict = scrub_dict_string_fields(&entry.dict, "document /Info", None, &mut ctx);
        }
        if !tokens.is_empty() && outline_ids.contains(&id) {
            let mut ctx = FieldScrubCtx {
                tokens,
                raw_by_id: &raw_by_id,
                ref_counts: &ref_counts,
                blank_ids: &mut blank_ids,
                stats: &mut stats,
            };
            entry.dict = scrub_dict_string_fields(
                &entry.dict,
                "bookmarks (/Outlines)",
                Some("/Title"),
                &mut ctx,
            );
            entry.dict = strip_outline_action_if_matching(&entry.dict, &mut ctx);
        }
        if !tokens.is_empty()
            && xmp_ids.contains(&id)
            && let Some(ref stm) = entry.stream
            && let Some(next_stm) = scrub_xmp_stream(&entry.dict, stm, tokens, &mut stats)
        {
            entry.stream = Some(next_stm);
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
        if !tokens.is_empty()
            && (entry.dict.contains("/Alt")
                || entry.dict.contains("/ActualText")
                || entry.dict.contains("/E"))
        {
            let (next, rem) = strip_alt_keys_if_matching(&entry.dict, tokens);
            if rem > 0 {
                entry.dict = next;
                stats.scrubbed_alt_count += rem;
                stats.changed = true;
            }
        }
        if !tokens.is_empty()
            && !xmp_ids.contains(&id)
            && get_dict_entry_value(&entry.dict, "/Subtype").as_deref() != Some("/Image")
            && let Some(ref stm) = entry.stream
            && let Some((next_stm, rem)) =
                scrub_marked_content_stream(&entry.dict, stm, tokens, &mut stats.warnings)
        {
            entry.stream = Some(next_stm);
            stats.scrubbed_alt_count += rem;
            stats.changed = true;
        }
        entries.insert(id, entry);
    }
    for id in blank_ids {
        if let Some(e) = entries.get_mut(&id) {
            e.dict = "()".to_string();
        }
    }
    stats
}
