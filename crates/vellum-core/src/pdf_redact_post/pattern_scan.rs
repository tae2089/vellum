//! Reachable tiling `/PatternType 1` remaining-location scanner (#3991).
//! Never emits redacted text.

use std::collections::{BTreeMap, BTreeSet};

use crate::pdf_type3_redact::pdf_parse::latin1_to_string;

use super::dict_scan::{
    dict_value_slice, get_dict_entry_value, parse_single_ref, scan_dict_spans, scan_pdf_references,
};
use super::remaining_terms::{RemainingLocation, text_matches_query_terms};
use super::resource_prune::{
    collect_subdict_refs, decode_content_stream, is_tiling_pattern, resolve_dict,
};
use super::text_scrub::{decode_utf16_be, decode_utf16_le};
use super::unpack::PdfObjEntry;
use super::verify_cmap::{FontRegistry, build_font_registry};
use super::verify_ops::extract_strings_and_ops;

pub(crate) fn skip_comment(bytes: &[u8], mut i: usize) -> usize {
    while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
        i += 1;
    }
    i
}

pub(crate) fn skip_literal_str(bytes: &[u8], start: usize) -> usize {
    let (mut i, mut depth) = (start + 1, 1usize);
    while i < bytes.len() && depth > 0 {
        match bytes[i] {
            b'\\' => i += 2,
            b'(' => {
                depth += 1;
                i += 1;
            }
            b')' => {
                depth -= 1;
                i += 1;
            }
            _ => i += 1,
        }
    }
    i.min(bytes.len())
}

pub(crate) fn skip_hex_str(bytes: &[u8], start: usize) -> usize {
    let mut i = start + 1;
    while i < bytes.len() && bytes[i] != b'>' {
        i += 1;
    }
    (i + 1).min(bytes.len())
}

fn unescape_literal_bytes(raw: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(raw.len());
    let mut i = 0usize;
    while i < raw.len() {
        if raw[i] != b'\\' || i + 1 >= raw.len() {
            out.push(raw[i]);
            i += 1;
            continue;
        }
        let next = raw[i + 1];
        match next {
            b'n' | b'r' | b't' | b'b' | b'f' => {
                out.push(match next {
                    b'n' => b'\n',
                    b'r' => b'\r',
                    b't' => b'\t',
                    b'b' => 0x08,
                    _ => 0x0c,
                });
                i += 2;
            }
            b'\r' => i += if raw.get(i + 2) == Some(&b'\n') { 3 } else { 2 },
            b'\n' => i += 2,
            b'0'..=b'7' => {
                let mut val = u32::from(next - b'0');
                let mut step = 2usize;
                for off in 2..=3 {
                    if let Some(&d) = raw.get(i + off)
                        && (b'0'..=b'7').contains(&d)
                    {
                        val = (val << 3) | u32::from(d - b'0');
                        step += 1;
                    } else {
                        break;
                    }
                }
                out.push(u8::try_from(val & 0xff).unwrap_or(0));
                i += step;
            }
            other => {
                out.push(other);
                i += 2;
            }
        }
    }
    out
}

fn decode_hex_bytes(raw: &[u8]) -> Vec<u8> {
    let nibbles: Vec<u8> = raw
        .iter()
        .filter_map(|&b| match b {
            b'0'..=b'9' => Some(b - b'0'),
            b'a'..=b'f' => Some(b - b'a' + 10),
            b'A'..=b'F' => Some(b - b'A' + 10),
            _ => None,
        })
        .collect();
    nibbles
        .chunks(2)
        .map(|c| (c[0] << 4) | c.get(1).copied().unwrap_or(0))
        .collect()
}

fn push_decoded_text(bytes: &[u8], out: &mut String) {
    if bytes.starts_with(&[0xfe, 0xff]) {
        out.push_str(&decode_utf16_be(&bytes[2..]));
    } else if bytes.starts_with(&[0xff, 0xfe]) {
        out.push_str(&decode_utf16_le(&bytes[2..]));
    } else if let Ok(s) = std::str::from_utf8(bytes) {
        out.push_str(s);
    } else {
        out.push_str(&latin1_to_string(bytes));
    }
}

fn extract_stream_searchable_text(decoded: &[u8]) -> String {
    let mut out = String::new();
    let mut i = 0usize;
    while i < decoded.len() {
        match decoded[i] {
            b'%' => i = skip_comment(decoded, i + 1),
            b'(' => {
                let end = skip_literal_str(decoded, i);
                let inner_end = end.saturating_sub(1).max(i + 1);
                push_decoded_text(
                    &unescape_literal_bytes(&decoded[i + 1..inner_end]),
                    &mut out,
                );
                i = end;
            }
            b'<' if decoded.get(i + 1) == Some(&b'<') => i += 2,
            b'<' => {
                let end = skip_hex_str(decoded, i);
                let inner_end = if end > i + 1 && decoded.get(end - 1) == Some(&b'>') {
                    end - 1
                } else {
                    end
                };
                push_decoded_text(&decode_hex_bytes(&decoded[i + 1..inner_end]), &mut out);
                i = end;
            }
            b'T' | b'\'' | b'"' => {
                out.push(' ');
                i += 1;
            }
            _ => i += 1,
        }
    }
    out.push(' ');
    push_decoded_text(decoded, &mut out);
    out
}

fn collect_ap_streams(dict: &str, entries: &BTreeMap<u32, PdfObjEntry>, out: &mut Vec<u32>) {
    let Some(ap_raw) = get_dict_entry_value(dict, "/AP") else {
        return;
    };
    let ap_dict = resolve_dict(&ap_raw, entries);
    for key in ["/N", "/R", "/D"] {
        let Some(sub_raw) = get_dict_entry_value(ap_dict, key) else {
            continue;
        };
        if let Some(id) = parse_single_ref(&sub_raw) {
            if let Some(e) = entries.get(&id) {
                if e.stream.is_some() {
                    out.push(id);
                } else {
                    for span in scan_dict_spans(&e.dict) {
                        if let Some(cid) = parse_single_ref(&dict_value_slice(&e.dict, &span)) {
                            out.push(cid);
                        }
                    }
                }
            }
        } else if sub_raw.trim_start().starts_with("<<") {
            for span in scan_dict_spans(&sub_raw) {
                if let Some(cid) = parse_single_ref(&dict_value_slice(&sub_raw, &span)) {
                    out.push(cid);
                }
            }
        }
    }
}

fn extend_font_map(
    inherited: &BTreeMap<String, u32>,
    owner_dict: &str,
    entries: &BTreeMap<u32, PdfObjEntry>,
) -> BTreeMap<String, u32> {
    let mut map = inherited.clone();
    if let Some(res_raw) = get_dict_entry_value(owner_dict, "/Resources") {
        let res_dict = resolve_dict(&res_raw, entries);
        for (name, fid) in collect_subdict_refs(res_dict, "/Font", entries) {
            map.insert(name, fid);
        }
    }
    map
}

fn pattern_matches_terms(
    entry: &PdfObjEntry,
    font_map: &BTreeMap<String, u32>,
    registry: &FontRegistry,
    entries: &BTreeMap<u32, PdfObjEntry>,
    terms: &[String],
) -> bool {
    let Some(decoded) = decode_content_stream(entry, entries) else {
        return false;
    };
    let mut text = extract_stream_searchable_text(&decoded);
    let mut corpus = Vec::new();
    let mut reasons = Vec::new();
    extract_strings_and_ops(
        &latin1_to_string(&decoded),
        font_map,
        registry,
        &mut corpus,
        &mut reasons,
    );
    if !corpus.is_empty() {
        text.push(' ');
        text.push_str(&corpus.join(" "));
    }
    text_matches_query_terms(&text, terms)
}

struct PatternScanCtx<'a> {
    entries: &'a BTreeMap<u32, PdfObjEntry>,
    registry: &'a FontRegistry,
    terms: &'a [String],
    seen_patterns: BTreeSet<u32>,
    out: &'a mut BTreeSet<RemainingLocation>,
}

fn walk_scope_for_patterns(
    start_id: u32,
    initial_fonts: &BTreeMap<String, u32>,
    page_index: Option<u32>,
    ctx: &mut PatternScanCtx<'_>,
    visited: &mut BTreeSet<u32>,
) {
    let mut stack = vec![(start_id, initial_fonts.clone())];
    while let Some((id, inherited)) = stack.pop() {
        if !visited.insert(id) {
            continue;
        }
        let Some(entry) = ctx.entries.get(&id) else {
            continue;
        };
        let fonts = extend_font_map(&inherited, &entry.dict, ctx.entries);
        if is_tiling_pattern(entry) {
            ctx.seen_patterns.insert(id);
            if pattern_matches_terms(entry, &fonts, ctx.registry, ctx.entries, ctx.terms) {
                ctx.out.insert(RemainingLocation {
                    kind: "pattern".to_string(),
                    page_index,
                });
            }
        }
        if let Some(res_raw) = get_dict_entry_value(&entry.dict, "/Resources") {
            let res_dict = resolve_dict(&res_raw, ctx.entries);
            for cat in ["/Pattern", "/XObject"] {
                for (_, cid) in collect_subdict_refs(res_dict, cat, ctx.entries) {
                    if !visited.contains(&cid) {
                        stack.push((cid, fonts.clone()));
                    }
                }
            }
        }
    }
}

/// Scans reachable tiling `/PatternType 1` streams (including nested patterns, Form XObjects,
/// and annotation `/AP` streams) with `/ToUnicode` CMap decoding and font inheritance (#3991, #4039).
pub(crate) fn scan_remaining_patterns(
    pages: &[u32],
    entries: &BTreeMap<u32, PdfObjEntry>,
    terms: &[String],
    out: &mut BTreeSet<RemainingLocation>,
) {
    let dicts: BTreeMap<u32, String> = entries
        .iter()
        .map(|(&id, e)| (id, e.dict.clone()))
        .collect();
    let streams: BTreeMap<u32, &[u8]> = entries
        .iter()
        .filter_map(|(&id, e)| e.stream.as_deref().map(|s| (id, s)))
        .collect();
    let registry = build_font_registry(&dicts, &streams);
    let empty_fonts = BTreeMap::new();
    let mut ctx = PatternScanCtx {
        entries,
        registry: &registry,
        terms,
        seen_patterns: BTreeSet::new(),
        out,
    };
    for (idx, &page_id) in pages.iter().enumerate() {
        let Ok(page_i) = u32::try_from(idx) else {
            continue;
        };
        let page_fonts = entries.get(&page_id).map_or_else(BTreeMap::new, |p| {
            extend_font_map(&empty_fonts, &p.dict, entries)
        });
        let mut visited = BTreeSet::new();
        walk_scope_for_patterns(page_id, &empty_fonts, Some(page_i), &mut ctx, &mut visited);
        if let Some(annots_raw) = entries
            .get(&page_id)
            .and_then(|p| get_dict_entry_value(&p.dict, "/Annots"))
        {
            for aid in scan_pdf_references(resolve_dict(&annots_raw, entries)) {
                let Some(annot) = entries.get(&aid) else {
                    continue;
                };
                let mut ap_ids = Vec::new();
                collect_ap_streams(&annot.dict, entries, &mut ap_ids);
                for ap_id in ap_ids {
                    walk_scope_for_patterns(
                        ap_id,
                        &page_fonts,
                        Some(page_i),
                        &mut ctx,
                        &mut visited,
                    );
                }
            }
        }
    }
    for (&id, entry) in entries {
        if ctx.seen_patterns.contains(&id) || !is_tiling_pattern(entry) {
            continue;
        }
        let local_fonts = extend_font_map(&empty_fonts, &entry.dict, entries);
        if pattern_matches_terms(entry, &local_fonts, &registry, entries, terms) {
            ctx.out.insert(RemainingLocation {
                kind: "pattern".to_string(),
                page_index: None,
            });
        }
    }
}
