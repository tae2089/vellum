//! Single-pass redaction integrity verification and page-body vs non-body leak
//! classification matching `redaction-verify.ts`, `redaction-verify-stream.ts`,
//! and `redaction-verify-classify.ts` (#1043, #1161, #3957).

use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;

use crate::pdf_type3_redact::pdf_parse::{
    find_dict_end, find_subslice, latin1_to_string, parse_ref_num, skip_ws_comments,
    string_to_latin1,
};

use super::dict_scan::{
    dict_value_slice, get_dict_entry_value, scan_dict_spans, scan_pdf_references,
};
use super::text_scrub::{decode_utf16_be, decode_utf16_le};
use super::unpack::{EncryptionState, PdfObjEntry};
use super::verify_classify::{build_location_map, decode_stream_payload};
use super::verify_cmap::{FontRegistry, build_font_registry};
use super::verify_ops::{collect_dictionary_strings, extract_strings_and_ops};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NonBodyLeak {
    pub term: String,
    pub location: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub object_number: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NonBodyUninspected {
    pub location: String,
    pub object_number: u32,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegrityReport {
    pub status: String,
    pub clean: bool,
    pub leaked_terms: Vec<String>,
    pub has_incremental_updates: bool,
    pub unverified_reasons: Vec<String>,
    pub inspected_streams: usize,
    pub uninspected_streams: usize,
    pub body_leaked_terms: Vec<String>,
    pub body_uninspected_streams: usize,
    pub non_body_leaks: Vec<NonBodyLeak>,
    pub non_body_uninspected: Vec<NonBodyUninspected>,
}

fn count_subslice(haystack: &[u8], needle: &[u8]) -> usize {
    let mut count = 0usize;
    let mut pos = 0usize;
    while let Some(idx) = find_subslice(haystack, needle, pos) {
        count += 1;
        pos = idx + needle.len();
    }
    count
}

fn resolve_inline_or_ref<'a>(raw: &'a str, dicts: &'a BTreeMap<u32, String>) -> Option<&'a str> {
    if let Some(id) = parse_ref_num(raw) {
        dicts.get(&id).map(String::as_str)
    } else if raw.trim_start().starts_with("<<") {
        Some(raw)
    } else {
        None
    }
}

fn collect_font_resources_from_res(
    res_raw: &str,
    dicts: &BTreeMap<u32, String>,
    out: &mut BTreeMap<String, u32>,
) {
    let Some(res_dict) = resolve_inline_or_ref(res_raw, dicts) else {
        return;
    };
    let Some(font_raw) = get_dict_entry_value(res_dict, "/Font") else {
        return;
    };
    let Some(font_dict) = resolve_inline_or_ref(&font_raw, dicts) else {
        return;
    };
    for span in scan_dict_spans(font_dict) {
        if let Some(id) = parse_ref_num(&dict_value_slice(font_dict, &span)) {
            out.entry(span.decoded_key).or_insert(id);
        }
    }
}

fn collect_font_resources(dict: &str, dicts: &BTreeMap<u32, String>) -> BTreeMap<String, u32> {
    let mut out = BTreeMap::new();
    if let Some(res_raw) = get_dict_entry_value(dict, "/Resources") {
        collect_font_resources_from_res(&res_raw, dicts, &mut out);
    }
    out
}

fn collect_inherited_page_fonts(
    page_dict: &str,
    dicts: &BTreeMap<u32, String>,
) -> BTreeMap<String, u32> {
    let mut out = collect_font_resources(page_dict, dicts);
    let mut seen = BTreeSet::new();
    let mut parent = get_dict_entry_value(page_dict, "/Parent").and_then(|v| parse_ref_num(&v));
    while let Some(pid) = parent {
        if !seen.insert(pid) {
            break;
        }
        let Some(pdict) = dicts.get(&pid) else {
            break;
        };
        if let Some(res_raw) = get_dict_entry_value(pdict, "/Resources") {
            collect_font_resources_from_res(&res_raw, dicts, &mut out);
        }
        parent = get_dict_entry_value(pdict, "/Parent").and_then(|v| parse_ref_num(&v));
    }
    out
}

fn push_decoded_stream_corpus(bytes: &[u8], corpus: &mut Vec<String>) -> String {
    let text = latin1_to_string(bytes);
    corpus.push(text.clone());
    corpus.push(String::from_utf8_lossy(bytes).into_owned());
    if bytes.starts_with(&[0xfe, 0xff]) {
        corpus.push(decode_utf16_be(&bytes[2..]));
    }
    if bytes.starts_with(&[0xff, 0xfe]) {
        corpus.push(decode_utf16_le(&bytes[2..]));
    }
    text
}

fn has_unparsed_stream(dict: &str) -> bool {
    let bytes = string_to_latin1(dict);
    find_dict_end(&bytes, skip_ws_comments(&bytes, 0), 0).is_some_and(|d_end| {
        bytes
            .get(skip_ws_comments(&bytes, d_end)..)
            .is_some_and(|r| r.starts_with(b"stream"))
    })
}

fn dedup_preserve(items: Vec<String>) -> Vec<String> {
    let mut seen = BTreeSet::new();
    items
        .into_iter()
        .filter(|s| seen.insert(s.clone()))
        .collect()
}

struct VerifyAcc {
    unverified_reasons: Vec<String>,
    inspected_streams: usize,
    uninspected_streams: usize,
    body_uninspected_streams: usize,
    leaked_set: BTreeSet<String>,
    body_leaked_set: BTreeSet<String>,
    non_body_leaks: Vec<NonBodyLeak>,
    non_body_uninspected: Vec<NonBodyUninspected>,
}

fn collect_font_files_and_maps(
    dicts: &BTreeMap<u32, String>,
) -> (BTreeSet<u32>, BTreeMap<u32, BTreeMap<String, u32>>) {
    let mut font_file_ids = BTreeSet::new();
    let mut content_font_maps = BTreeMap::new();
    for dict in dicts.values() {
        for key in ["/FontFile", "/FontFile2", "/FontFile3"] {
            if let Some(id) = get_dict_entry_value(dict, key).and_then(|v| parse_ref_num(&v)) {
                font_file_ids.insert(id);
            }
        }
        if get_dict_entry_value(dict, "/Type").as_deref() == Some("/Page") {
            let fonts = collect_inherited_page_fonts(dict, dicts);
            if !fonts.is_empty()
                && let Some(c_val) = get_dict_entry_value(dict, "/Contents")
            {
                for cid in scan_pdf_references(&c_val) {
                    content_font_maps.insert(cid, fonts.clone());
                }
            }
        }
    }
    (font_file_ids, content_font_maps)
}

#[allow(clippy::too_many_arguments)]
fn inspect_single_object(
    id: u32,
    dict: &str,
    streams: &BTreeMap<u32, &[u8]>,
    dicts: &BTreeMap<u32, String>,
    location: Option<&'static str>,
    font_file_ids: &BTreeSet<u32>,
    content_font_maps: &BTreeMap<u32, BTreeMap<String, u32>>,
    registry: &FontRegistry,
    ignored_streams: &BTreeSet<u32>,
    clean_terms: &[String],
    acc: &mut VerifyAcc,
) {
    let mut obj_corpus = Vec::new();
    let mut obj_uninspected = 0usize;
    let mut obj_reason = None::<String>;
    if get_dict_entry_value(dict, "/Type").as_deref() != Some("/XRef") {
        collect_dictionary_strings(dict, &mut obj_corpus);
    }
    if let Some(&raw_stm) = streams.get(&id) {
        let skip = font_file_ids.contains(&id)
            || get_dict_entry_value(dict, "/Type").as_deref() == Some("/XRef")
            || get_dict_entry_value(dict, "/Subtype").as_deref() == Some("/Image");
        if !skip && !ignored_streams.contains(&id) {
            match decode_stream_payload(raw_stm, dict, Some(dicts)) {
                Ok(decoded) => {
                    acc.inspected_streams += 1;
                    let text = push_decoded_stream_corpus(&decoded, &mut obj_corpus);
                    let own = collect_font_resources(dict, dicts);
                    let fm = if own.is_empty() {
                        content_font_maps.get(&id).unwrap_or(&own)
                    } else {
                        &own
                    };
                    extract_strings_and_ops(
                        &text,
                        fm,
                        registry,
                        &mut obj_corpus,
                        &mut acc.unverified_reasons,
                    );
                }
                Err(reason) => {
                    obj_uninspected = 1;
                    obj_reason = Some(reason.clone());
                    acc.unverified_reasons
                        .push(format!("Object {id}: {reason}"));
                }
            }
        }
    } else if has_unparsed_stream(dict) && !ignored_streams.contains(&id) {
        obj_uninspected = 1;
        let r = format!("Object {id} contains an unparseable stream.");
        obj_reason = Some(r.clone());
        acc.unverified_reasons.push(r);
    }
    if obj_uninspected > 0 {
        acc.uninspected_streams += obj_uninspected;
        if let Some(loc) = location {
            acc.non_body_uninspected.push(NonBodyUninspected {
                location: loc.to_string(),
                object_number: id,
                reason: obj_reason.unwrap_or_else(|| "Stream could not be inspected.".to_string()),
            });
        } else {
            acc.body_uninspected_streams += obj_uninspected;
        }
    }
    for term in clean_terms {
        if !dict.contains(term.as_str()) && !obj_corpus.iter().any(|c| c.contains(term.as_str())) {
            continue;
        }
        acc.leaked_set.insert(term.clone());
        if let Some(loc) = location {
            acc.non_body_leaks.push(NonBodyLeak {
                term: term.clone(),
                location: loc.to_string(),
                object_number: Some(id),
            });
        } else {
            acc.body_leaked_set.insert(term.clone());
        }
    }
}

pub(crate) fn verify_integrity_single_pass(
    pdf_bytes: &[u8],
    enc_state: EncryptionState,
    entries: &BTreeMap<u32, PdfObjEntry>,
    terms: &[String],
    ignored_streams: &BTreeSet<u32>,
) -> IntegrityReport {
    let raw = latin1_to_string(pdf_bytes);
    let utf8 = String::from_utf8_lossy(pdf_bytes);
    let has_incremental_updates = count_subslice(pdf_bytes, b"%%EOF") > 1;
    let mut acc = VerifyAcc {
        unverified_reasons: Vec::new(),
        inspected_streams: 0,
        uninspected_streams: 0,
        body_uninspected_streams: 0,
        leaked_set: BTreeSet::new(),
        body_leaked_set: BTreeSet::new(),
        non_body_leaks: Vec::new(),
        non_body_uninspected: Vec::new(),
    };
    match enc_state {
        EncryptionState::Encrypted => acc
            .unverified_reasons
            .push("Document is encrypted; contents could not be verified.".to_string()),
        EncryptionState::Unknown => acc
            .unverified_reasons
            .push("Document structure or encryption state could not be determined.".to_string()),
        EncryptionState::Unencrypted => {}
    }
    if has_incremental_updates {
        acc.unverified_reasons.push(
            "Document contains incremental updates (multiple %%EOF markers); earlier revisions may retain data."
                .to_string(),
        );
    }
    let active: Vec<&PdfObjEntry> = if enc_state == EncryptionState::Encrypted {
        Vec::new()
    } else {
        entries.values().collect()
    };
    let dicts: BTreeMap<u32, String> = active.iter().map(|e| (e.obj_num, e.dict.clone())).collect();
    let streams: BTreeMap<u32, &[u8]> = active
        .iter()
        .filter_map(|e| e.stream.as_deref().map(|s| (e.obj_num, s)))
        .collect();
    let location_map = build_location_map(pdf_bytes, &dicts);
    let registry = build_font_registry(&dicts, &streams);
    let (font_file_ids, content_font_maps) = collect_font_files_and_maps(&dicts);
    let clean_terms = dedup_preserve(
        terms
            .iter()
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .collect(),
    );
    for term in &clean_terms {
        if raw.contains(term.as_str()) || utf8.contains(term.as_str()) {
            acc.leaked_set.insert(term.clone());
        }
    }
    for (&id, dict) in &dicts {
        inspect_single_object(
            id,
            dict,
            &streams,
            &dicts,
            location_map.get(&id).copied(),
            &font_file_ids,
            &content_font_maps,
            &registry,
            ignored_streams,
            &clean_terms,
            &mut acc,
        );
    }
    let deduped_reasons = dedup_preserve(acc.unverified_reasons);
    let has_unverified =
        !deduped_reasons.is_empty() || acc.uninspected_streams > 0 || has_incremental_updates;
    let status = if !acc.leaked_set.is_empty() {
        "leaked"
    } else if has_unverified {
        "unverified"
    } else {
        "clean"
    };
    IntegrityReport {
        status: status.to_string(),
        clean: status == "clean",
        leaked_terms: acc.leaked_set.into_iter().collect(),
        has_incremental_updates,
        unverified_reasons: deduped_reasons,
        inspected_streams: acc.inspected_streams,
        uninspected_streams: acc.uninspected_streams,
        body_leaked_terms: acc.body_leaked_set.into_iter().collect(),
        body_uninspected_streams: acc.body_uninspected_streams,
        non_body_leaks: acc.non_body_leaks,
        non_body_uninspected: acc.non_body_uninspected,
    }
}
