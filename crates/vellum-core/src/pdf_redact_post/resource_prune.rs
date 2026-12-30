//! Unused `/Resources` pruning (`/Pattern`, `/XObject`, `/Shading`) for post-redaction cleanup (#3991).

use std::collections::{BTreeMap, BTreeSet};

use crate::pdf_type3_redact::pdf_parse::{
    decode_name_raw, is_delim, is_ws, latin1_to_string, string_to_latin1,
};
use crate::zlib_inflate::zlib_inflate;

use super::dict_scan::{
    dict_value_slice, get_dict_entry_value, parse_single_ref, replace_dict_key_value,
    scan_dict_spans, scan_pdf_references, strip_balanced_dict_entry,
};
use super::meta_side_helpers::is_metadata_protected;
use super::pattern_scan::{skip_comment, skip_hex_str, skip_literal_str};
use super::rebuild::filter_reachable;
use super::unpack::PdfObjEntry;

const MAX_STREAM_INFLATE_BYTES: usize = 16 * 1024 * 1024;
const PRUNABLE_CATS: &[&str] = &["/Pattern", "/XObject", "/Shading"];
const MAX_PRUNE_PASSES: usize = 8;

pub(crate) fn decode_content_stream(entry: &PdfObjEntry) -> Option<Vec<u8>> {
    let raw = entry.stream.as_deref()?;
    match get_dict_entry_value(&entry.dict, "/Filter").as_deref() {
        None => Some(raw.to_vec()),
        Some("/FlateDecode" | "[/FlateDecode]" | "/Fl" | "[/Fl]") => {
            zlib_inflate(raw, MAX_STREAM_INFLATE_BYTES).ok()
        }
        Some(_) => None,
    }
}

pub(crate) fn is_tiling_pattern(entry: &PdfObjEntry) -> bool {
    get_dict_entry_value(&entry.dict, "/PatternType").as_deref() == Some("1")
}

fn is_form_xobject(entry: &PdfObjEntry) -> bool {
    entry.stream.is_some()
        && get_dict_entry_value(&entry.dict, "/Subtype").as_deref() == Some("/Form")
}

pub(crate) fn resolve_dict<'a>(raw: &'a str, entries: &'a BTreeMap<u32, PdfObjEntry>) -> &'a str {
    parse_single_ref(raw)
        .and_then(|id| entries.get(&id))
        .map_or(raw, |e| e.dict.as_str())
}

pub(crate) fn collect_subdict_refs(
    res_dict: &str,
    cat: &str,
    entries: &BTreeMap<u32, PdfObjEntry>,
) -> Vec<(String, u32)> {
    let Some(sub_raw) = get_dict_entry_value(res_dict, cat) else {
        return Vec::new();
    };
    let sub_dict = resolve_dict(&sub_raw, entries);
    scan_dict_spans(sub_dict)
        .into_iter()
        .filter_map(|span| {
            parse_single_ref(&dict_value_slice(sub_dict, &span)).map(|id| (span.decoded_key, id))
        })
        .collect()
}

fn scan_pdf_name_tokens(bytes: &[u8], out: &mut BTreeSet<String>) {
    let mut i = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b'%' => i = skip_comment(bytes, i + 1),
            b'(' => i = skip_literal_str(bytes, i),
            b'<' if bytes.get(i + 1) == Some(&b'<') => i += 2,
            b'<' => i = skip_hex_str(bytes, i),
            b'/' => {
                let start = i;
                i += 1;
                while i < bytes.len() && !is_ws(bytes[i]) && !is_delim(bytes[i]) {
                    i += 1;
                }
                if i > start + 1 {
                    out.insert(decode_name_raw(&latin1_to_string(&bytes[start..i])));
                }
            }
            _ => i += 1,
        }
    }
}

fn owner_content_streams(id: u32, entries: &BTreeMap<u32, PdfObjEntry>) -> Vec<u32> {
    let Some(entry) = entries.get(&id) else {
        return Vec::new();
    };
    if entry.stream.is_some() {
        return vec![id];
    }
    let Some(raw) = get_dict_entry_value(&entry.dict, "/Contents") else {
        return Vec::new();
    };
    if let Some(cid) = parse_single_ref(&raw) {
        return entries.get(&cid).map_or_else(
            || vec![cid],
            |t| {
                if t.stream.is_none() && t.dict.trim_start().starts_with('[') {
                    scan_pdf_references(&t.dict)
                } else {
                    vec![cid]
                }
            },
        );
    }
    scan_pdf_references(&raw)
}

fn collect_owner_used_names(
    owner_id: u32,
    res_dict: &str,
    entries: &BTreeMap<u32, PdfObjEntry>,
) -> Option<BTreeSet<String>> {
    let mut used = BTreeSet::new();
    for span in scan_dict_spans(res_dict) {
        if !PRUNABLE_CATS.contains(&span.decoded_key.as_str()) {
            let raw = dict_value_slice(res_dict, &span);
            scan_pdf_name_tokens(&string_to_latin1(resolve_dict(&raw, entries)), &mut used);
        }
    }
    let mut queue = owner_content_streams(owner_id, entries);
    let mut visited = BTreeSet::new();
    while let Some(sid) = queue.pop() {
        if !visited.insert(sid) {
            continue;
        }
        let entry = entries.get(&sid)?;
        let decoded = decode_content_stream(entry)?;
        scan_pdf_name_tokens(&decoded, &mut used);
        // Any child Form XObject or tiling Pattern lacking its own /Resources inherits this scope.
        for cat in ["/XObject", "/Pattern"] {
            for (name, cid) in collect_subdict_refs(res_dict, cat, entries) {
                if !used.contains(&name) || visited.contains(&cid) {
                    continue;
                }
                if let Some(child) = entries.get(&cid)
                    && (is_form_xobject(child) || is_tiling_pattern(child))
                    && get_dict_entry_value(&child.dict, "/Resources").is_none()
                {
                    queue.push(cid);
                }
            }
        }
    }
    Some(used)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum DictLoc {
    Indirect(u32),
    Inline(u32),
}

fn res_target(owner_id: u32, owner_dict: &str) -> Option<(DictLoc, String)> {
    let raw = get_dict_entry_value(owner_dict, "/Resources")?;
    if let Some(rid) = parse_single_ref(&raw) {
        Some((DictLoc::Indirect(rid), raw))
    } else if raw.trim_start().starts_with("<<") {
        Some((DictLoc::Inline(owner_id), raw))
    } else {
        None
    }
}

fn get_res_dict(loc: DictLoc, entries: &BTreeMap<u32, PdfObjEntry>) -> Option<String> {
    match loc {
        DictLoc::Indirect(rid) => entries.get(&rid).map(|e| e.dict.clone()),
        DictLoc::Inline(oid) => entries
            .get(&oid)
            .and_then(|e| get_dict_entry_value(&e.dict, "/Resources")),
    }
}

fn prune_subdict_keys(sub_dict: &str, unused: &BTreeSet<String>) -> (String, bool) {
    let mut next = sub_dict.to_string();
    let mut changed = false;
    for key in unused {
        let (stripped, count) = strip_balanced_dict_entry(&next, key);
        if count > 0 {
            next = stripped;
            changed = true;
        }
    }
    (next, changed)
}

fn merge_used(slot: &mut Option<BTreeSet<String>>, next: Option<&BTreeSet<String>>) {
    match (slot, next) {
        (Some(acc), Some(n)) => acc.extend(n.iter().cloned()),
        (s, None) => *s = None,
        (None, Some(_)) => {}
    }
}

fn prune_indirect_subdicts(
    entries: &mut BTreeMap<u32, PdfObjEntry>,
    used_by_res: &BTreeMap<DictLoc, Option<BTreeSet<String>>>,
    preserve_metadata: bool,
) -> bool {
    let mut all_keys: BTreeMap<u32, BTreeSet<String>> = BTreeMap::new();
    let mut protected: BTreeMap<u32, BTreeSet<String>> = BTreeMap::new();
    let mut used_keys: BTreeMap<u32, Option<BTreeSet<String>>> = BTreeMap::new();
    for (&res_loc, used_opt) in used_by_res {
        let Some(res_dict) = get_res_dict(res_loc, entries) else {
            continue;
        };
        for &cat in PRUNABLE_CATS {
            let Some(sid) = get_dict_entry_value(&res_dict, cat).and_then(|r| parse_single_ref(&r))
            else {
                continue;
            };
            let Some(sub_entry) = entries.get(&sid) else {
                continue;
            };
            let ks = all_keys.entry(sid).or_default();
            let pk = protected.entry(sid).or_default();
            for span in scan_dict_spans(&sub_entry.dict) {
                let val = dict_value_slice(&sub_entry.dict, &span);
                if is_metadata_protected(cat, &val, entries, preserve_metadata) {
                    pk.insert(span.decoded_key.clone());
                }
                ks.insert(span.decoded_key);
            }
            let slot = used_keys
                .entry(sid)
                .or_insert_with(|| Some(BTreeSet::new()));
            merge_used(slot, used_opt.as_ref());
        }
    }
    let mut changed = false;
    for (sid, ks) in &all_keys {
        let Some(Some(used)) = used_keys.get(sid) else {
            continue;
        };
        let pk = protected.get(sid);
        let unused: BTreeSet<String> = ks
            .iter()
            .filter(|k| !used.contains(*k) && !pk.is_some_and(|p| p.contains(*k)))
            .cloned()
            .collect();
        if !unused.is_empty()
            && let Some(entry) = entries.get_mut(sid)
        {
            let (next, c) = prune_subdict_keys(&entry.dict, &unused);
            if c {
                entry.dict = next;
                changed = true;
            }
        }
    }
    changed
}

fn prune_inline_and_empty_subdicts(
    entries: &mut BTreeMap<u32, PdfObjEntry>,
    used_by_res: &BTreeMap<DictLoc, Option<BTreeSet<String>>>,
    preserve_metadata: bool,
) -> bool {
    let mut changed = false;
    for (&res_loc, used_opt) in used_by_res {
        let Some(used) = used_opt else {
            continue;
        };
        let Some(mut next_res) = get_res_dict(res_loc, entries) else {
            continue;
        };
        let mut res_changed = false;
        for &cat in PRUNABLE_CATS {
            let Some(sub_raw) = get_dict_entry_value(&next_res, cat) else {
                continue;
            };
            if let Some(sid) = parse_single_ref(&sub_raw) {
                if let Some(se) = entries.get(&sid)
                    && scan_dict_spans(&se.dict).is_empty()
                {
                    next_res = replace_dict_key_value(&next_res, cat, None);
                    res_changed = true;
                }
                continue;
            }
            if !sub_raw.trim_start().starts_with("<<") {
                continue;
            }
            let unused: BTreeSet<String> = scan_dict_spans(&sub_raw)
                .into_iter()
                .filter(|s| {
                    !used.contains(&s.decoded_key)
                        && !is_metadata_protected(
                            cat,
                            &dict_value_slice(&sub_raw, s),
                            entries,
                            preserve_metadata,
                        )
                })
                .map(|s| s.decoded_key)
                .collect();
            if unused.is_empty() {
                continue;
            }
            let (next_sub, c) = prune_subdict_keys(&sub_raw, &unused);
            if !c {
                continue;
            }
            let rep = (!scan_dict_spans(&next_sub).is_empty()).then_some(next_sub.as_str());
            next_res = replace_dict_key_value(&next_res, cat, rep);
            res_changed = true;
        }
        if !res_changed {
            continue;
        }
        changed = true;
        match res_loc {
            DictLoc::Indirect(rid) => {
                if let Some(e) = entries.get_mut(&rid) {
                    e.dict = next_res;
                }
            }
            DictLoc::Inline(oid) => {
                if let Some(e) = entries.get_mut(&oid) {
                    e.dict = replace_dict_key_value(&e.dict, "/Resources", Some(&next_res));
                }
            }
        }
    }
    changed
}

fn run_single_prune_pass(
    entries: &mut BTreeMap<u32, PdfObjEntry>,
    root_id: u32,
    preserve_metadata: bool,
) -> bool {
    let reachable = filter_reachable(entries, &[root_id]);
    let mut used_by_res: BTreeMap<DictLoc, Option<BTreeSet<String>>> = BTreeMap::new();
    for &id in &reachable {
        let Some(entry) = entries.get(&id) else {
            continue;
        };
        let is_owner = get_dict_entry_value(&entry.dict, "/Type").as_deref() == Some("/Page")
            || entry.stream.is_some();
        if !is_owner {
            continue;
        }
        let Some((loc, res_raw)) = res_target(id, &entry.dict) else {
            continue;
        };
        let res_dict = resolve_dict(&res_raw, entries).to_string();
        let owner_names = collect_owner_used_names(id, &res_dict, entries);
        let slot = used_by_res
            .entry(loc)
            .or_insert_with(|| Some(BTreeSet::new()));
        merge_used(slot, owner_names.as_ref());
    }
    let c1 = prune_indirect_subdicts(entries, &used_by_res, preserve_metadata);
    let c2 = prune_inline_and_empty_subdicts(entries, &used_by_res, preserve_metadata);
    c1 || c2
}

/// Removes unreferenced `/Pattern`, `/XObject`, and `/Shading` entries from reachable `/Resources`
/// dictionaries iteratively. When `preserve_metadata` is set, only unused `/XObject` or `/Shading`
/// entries whose subgraph contains `/Metadata` are retained (#3991, #4038).
pub(crate) fn prune_unused_resources_in_place(
    entries: &mut BTreeMap<u32, PdfObjEntry>,
    root_id: u32,
    preserve_metadata: bool,
) -> bool {
    if root_id == 0 {
        return false;
    }
    let mut any_changed = false;
    for _ in 0..MAX_PRUNE_PASSES {
        if !run_single_prune_pass(entries, root_id, preserve_metadata) {
            break;
        }
        any_changed = true;
    }
    any_changed
}
