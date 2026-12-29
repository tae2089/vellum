//! Detached annotation detection, standalone `/OBJR` cleanup, and `/StructElem /K` +
//! `/ParentTree /Nums` scrubbing for tagged PDFs (#3958).

use std::collections::{BTreeMap, BTreeSet};

use crate::pdf_type3_redact::pdf_parse::{is_ws, latin1_to_string, string_to_latin1};

use super::dict_scan::{
    dict_value_slice, extract_ref_obj_num, get_dict_entry_value, parse_single_ref,
    replace_dict_key_value, scan_dict_spans, scan_pdf_references, skip_pdf_value_lenient,
    strip_balanced_dict_entry,
};

pub(crate) fn split_balanced_array_items(array_text: &str) -> Option<Vec<String>> {
    let trimmed = array_text.trim();
    if !trimmed.starts_with('[') || !trimmed.ends_with(']') {
        return None;
    }
    let bytes = string_to_latin1(&trimmed[1..trimmed.len() - 1]);
    let mut items = Vec::new();
    let mut i = 0usize;
    while i < bytes.len() {
        while i < bytes.len() && is_ws(bytes[i]) {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let end = skip_pdf_value_lenient(&bytes, i);
        if end <= i {
            break;
        }
        items.push(latin1_to_string(&bytes[i..end]).trim().to_string());
        i = end;
    }
    Some(items)
}

const ANNOT_SUBTYPES: &[&str] = &[
    "/Link",
    "/Text",
    "/FreeText",
    "/Line",
    "/Square",
    "/Circle",
    "/Polygon",
    "/PolyLine",
    "/Highlight",
    "/Underline",
    "/Squiggly",
    "/StrikeOut",
    "/Stamp",
    "/Caret",
    "/Ink",
    "/Popup",
    "/FileAttachment",
    "/Sound",
    "/Movie",
    "/Screen",
    "/Widget",
    "/PrinterMark",
    "/TrapNet",
    "/Watermark",
    "/3D",
    "/Redact",
];

#[derive(Debug, Clone)]
pub(crate) struct AnnotNode {
    pub(crate) gen_num: u16,
    pub(crate) dict: String,
    pub(crate) stream: Option<Vec<u8>>,
    pub(crate) nm: Option<String>,
    pub(crate) local_name: Option<String>,
    pub(crate) parent_obj_num: Option<u32>,
    pub(crate) popup_obj_num: Option<u32>,
    pub(crate) irt_obj_num: Option<u32>,
    pub(crate) is_popup: bool,
    pub(crate) is_widget: bool,
}

#[derive(Default)]
pub(crate) struct StructScrubOwners {
    pub(crate) removed_struct_parents: BTreeSet<u32>,
    pub(crate) parent_tree_array_ids: BTreeSet<u32>,
    pub(crate) struct_k_array_ids: BTreeSet<u32>,
}

fn collect_array_refs(raw: &str, nodes: &BTreeMap<u32, AnnotNode>, out: &mut BTreeSet<u32>) {
    let trimmed = raw.trim();
    let body = if trimmed.starts_with('[') {
        trimmed
    } else {
        parse_single_ref(trimmed)
            .and_then(|id| nodes.get(&id).map(|n| n.dict.as_str()))
            .unwrap_or("")
    };
    out.extend(scan_pdf_references(body));
}

pub(crate) fn expand_linked_targets(nodes: &BTreeMap<u32, AnnotNode>, set: &mut BTreeSet<u32>) {
    let mut changed = true;
    while changed {
        changed = false;
        let mut to_add = Vec::new();
        for (&obj_num, node) in nodes {
            if set.contains(&obj_num)
                && let Some(p) = node.popup_obj_num
                && !set.contains(&p)
            {
                to_add.push(p);
            }
            if !set.contains(&obj_num) {
                let linked_popup =
                    node.is_popup && node.parent_obj_num.is_some_and(|p| set.contains(&p));
                let linked_reply = node.irt_obj_num.is_some_and(|r| set.contains(&r));
                if linked_popup || linked_reply {
                    to_add.push(obj_num);
                }
            }
        }
        for id in to_add {
            if set.insert(id) {
                changed = true;
            }
        }
    }
}

fn collect_live_form_field_obj_nums(nodes: &BTreeMap<u32, AnnotNode>, live: &mut BTreeSet<u32>) {
    let mut queue = Vec::new();
    for node in nodes.values() {
        for span in scan_dict_spans(&node.dict) {
            if span.decoded_key == "/Fields" {
                let mut refs = BTreeSet::new();
                collect_array_refs(&dict_value_slice(&node.dict, &span), nodes, &mut refs);
                queue.extend(refs);
            }
        }
    }
    while let Some(id) = queue.pop() {
        if !live.insert(id) {
            continue;
        }
        let Some(node) = nodes.get(&id) else {
            continue;
        };
        for span in scan_dict_spans(&node.dict) {
            if span.decoded_key == "/Kids" {
                let mut kids = BTreeSet::new();
                collect_array_refs(&dict_value_slice(&node.dict, &span), nodes, &mut kids);
                queue.extend(kids);
            }
        }
    }
}

fn collect_live_page_annot_obj_nums(nodes: &BTreeMap<u32, AnnotNode>) -> BTreeSet<u32> {
    let mut live = BTreeSet::new();
    for node in nodes.values() {
        if get_dict_entry_value(&node.dict, "/Type").as_deref() != Some("/Page") {
            continue;
        }
        for span in scan_dict_spans(&node.dict) {
            if span.decoded_key == "/Annots" {
                collect_array_refs(&dict_value_slice(&node.dict, &span), nodes, &mut live);
            }
        }
    }
    collect_live_form_field_obj_nums(nodes, &mut live);
    expand_linked_targets(nodes, &mut live);
    live
}

fn is_detached_annot_candidate(dict: &str) -> bool {
    if get_dict_entry_value(dict, "/Type").as_deref() == Some("/Annot") {
        return true;
    }
    get_dict_entry_value(dict, "/Subtype").is_some_and(|s| ANNOT_SUBTYPES.contains(&s.as_str()))
}

fn collect_standalone_objrs(nodes: &BTreeMap<u32, AnnotNode>, removed: &mut BTreeSet<u32>) {
    if removed.is_empty() {
        return;
    }
    let mut add = Vec::new();
    for (&obj_num, node) in nodes {
        let is_objr = get_dict_entry_value(&node.dict, "/Type").as_deref() == Some("/OBJR");
        if is_objr
            && let Some(r) = extract_ref_obj_num(&node.dict, "/Obj")
            && removed.contains(&r)
        {
            add.push(obj_num);
        }
    }
    removed.extend(add);
}

fn collect_struct_owners(
    nodes: &BTreeMap<u32, AnnotNode>,
    removed: &BTreeSet<u32>,
) -> StructScrubOwners {
    let mut owners = StructScrubOwners::default();
    for &id in removed {
        if let Some(node) = nodes.get(&id)
            && let Some(sp) = get_dict_entry_value(&node.dict, "/StructParent")
                .and_then(|v| v.parse::<u32>().ok())
        {
            owners.removed_struct_parents.insert(sp);
        }
    }
    for node in nodes.values() {
        if let Some(r) = extract_ref_obj_num(&node.dict, "/Nums") {
            owners.parent_tree_array_ids.insert(r);
        }
        if let Some(r) = extract_ref_obj_num(&node.dict, "/K") {
            owners.struct_k_array_ids.insert(r);
        }
    }
    owners
}

pub(crate) fn collect_detached_annot_and_objr_targets(
    nodes: &BTreeMap<u32, AnnotNode>,
    removed: &mut BTreeSet<u32>,
    prune_unreachable: bool,
) -> StructScrubOwners {
    if prune_unreachable {
        let live = collect_live_page_annot_obj_nums(nodes);
        for (&obj_num, node) in nodes {
            if !live.contains(&obj_num) && is_detached_annot_candidate(&node.dict) {
                removed.insert(obj_num);
            }
        }
        expand_linked_targets(nodes, removed);
    }
    collect_standalone_objrs(nodes, removed);
    collect_struct_owners(nodes, removed)
}

fn should_drop_k_item(item: &str, removed: &BTreeSet<u32>) -> bool {
    if let Some(single) = parse_single_ref(item) {
        return removed.contains(&single);
    }
    if item.starts_with("<<")
        && get_dict_entry_value(item, "/Type").as_deref() == Some("/OBJR")
        && let Some(obj_ref) = extract_ref_obj_num(item, "/Obj")
    {
        return removed.contains(&obj_ref);
    }
    false
}

fn filter_k_array(array_text: &str, removed: &BTreeSet<u32>) -> Option<String> {
    let items = split_balanced_array_items(array_text)?;
    let kept: Vec<String> = items
        .iter()
        .filter(|it| !should_drop_k_item(it, removed))
        .cloned()
        .collect();
    if kept.len() == items.len() {
        return Some(array_text.to_string());
    }
    if kept.is_empty() {
        None
    } else {
        Some(format!("[ {} ]", kept.join(" ")))
    }
}

fn filter_nums_array(
    array_text: &str,
    removed: &BTreeSet<u32>,
    removed_parents: &BTreeSet<u32>,
) -> String {
    let Some(items) = split_balanced_array_items(array_text) else {
        return array_text.to_string();
    };
    let mut kept = Vec::with_capacity(items.len());
    let mut changed = false;
    let mut i = 0usize;
    while i + 1 < items.len() {
        let key_tok = &items[i];
        let val_tok = &items[i + 1];
        let key_drop = key_tok
            .parse::<u32>()
            .is_ok_and(|k| removed_parents.contains(&k));
        let val_drop = parse_single_ref(val_tok).is_some_and(|r| removed.contains(&r));
        if key_drop || val_drop {
            changed = true;
            i += 2;
            continue;
        }
        let next_val = if val_tok.starts_with('[') {
            filter_k_array(val_tok, removed)
        } else {
            Some(val_tok.clone())
        };
        if next_val.as_deref() != Some(val_tok.as_str()) {
            changed = true;
        }
        if let Some(nv) = next_val {
            kept.push(key_tok.clone());
            kept.push(nv);
        }
        i += 2;
    }
    if changed {
        format!("[ {} ]", kept.join(" "))
    } else {
        array_text.to_string()
    }
}

pub(crate) fn scrub_struct_elem_and_parent_tree_refs(
    dict: &str,
    obj_num: u32,
    removed: &BTreeSet<u32>,
    owners: &StructScrubOwners,
) -> String {
    if removed.is_empty() && owners.removed_struct_parents.is_empty() {
        return dict.to_string();
    }
    let mut out = dict.to_string();
    if let Some(val) = get_dict_entry_value(&out, "/K") {
        if val.starts_with('[') {
            let filtered = filter_k_array(&val, removed);
            if filtered.as_deref() != Some(val.as_str()) {
                out = replace_dict_key_value(&out, "/K", filtered.as_deref());
            }
        } else if should_drop_k_item(&val, removed) {
            out = strip_balanced_dict_entry(&out, "/K").0;
        }
    }
    if owners.struct_k_array_ids.contains(&obj_num) && out.trim().starts_with('[') {
        out = filter_k_array(&out, removed).unwrap_or_else(|| "[ ]".to_string());
    }
    if let Some(val) = get_dict_entry_value(&out, "/Nums")
        && val.starts_with('[')
    {
        let filtered = filter_nums_array(&val, removed, &owners.removed_struct_parents);
        if filtered != val {
            out = replace_dict_key_value(&out, "/Nums", Some(&filtered));
        }
    }
    if owners.parent_tree_array_ids.contains(&obj_num) && out.trim().starts_with('[') {
        out = filter_nums_array(&out, removed, &owners.removed_struct_parents);
    }
    out
}
