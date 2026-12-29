//! Annotation & AcroForm display-data scrubber + post-scrub zero-dangling-reference
//! verification matching `pdf-annot-redact-scrub.ts` and `pdf-annot-redact-parse.ts` (#1558, #3958).

use std::collections::{BTreeMap, BTreeSet};

use crate::pdf_type3_redact::pdf_parse::{latin1_to_string, string_to_latin1};

use super::dict_scan::{
    dict_value_slice, extract_ref_obj_num, get_dict_entry_value, parse_single_ref, scan_dict_spans,
    scan_pdf_references, strip_balanced_dict_entry,
};
use super::struct_scrub::{
    AnnotNode, StructScrubOwners, collect_detached_annot_and_objr_targets, expand_linked_targets,
    scrub_struct_elem_and_parent_tree_refs, split_balanced_array_items,
};
use super::text_scrub::decode_pdf_metadata_string;
use super::unpack::PdfObjEntry;

pub(super) const SCRUB_FIELD_KEYS: &[&str] = &[
    "/V",
    "/DV",
    "/RV",
    "/TU",
    "/TM",
    "/Opt",
    "/AP",
    "/MK",
    "/AS",
    "/I",
    "/A",
    "/AA",
    "/DA",
    "/DS",
    "/RC",
    "/Contents",
    "/Subj",
    "/E",
    "/Alt",
    "/ActualText",
    "/State",
    "/StateModel",
];

fn extract_string_entry(dict: &str, key: &str) -> Option<String> {
    let val = get_dict_entry_value(dict, key)?;
    let t = val.trim();
    if (t.starts_with('(') && t.ends_with(')'))
        || (t.starts_with('<') && !t.starts_with("<<") && t.ends_with('>'))
    {
        Some(decode_pdf_metadata_string(t))
    } else {
        None
    }
}

pub(super) fn build_annot_node_map(
    entries: &BTreeMap<u32, PdfObjEntry>,
) -> BTreeMap<u32, AnnotNode> {
    let mut map = BTreeMap::new();
    for (&obj_num, entry) in entries {
        let subtype = get_dict_entry_value(&entry.dict, "/Subtype");
        map.insert(
            obj_num,
            AnnotNode {
                gen_num: entry.gen_num,
                dict: entry.dict.clone(),
                stream: entry.stream.clone(),
                nm: extract_string_entry(&entry.dict, "/NM"),
                local_name: extract_string_entry(&entry.dict, "/T"),
                parent_obj_num: extract_ref_obj_num(&entry.dict, "/Parent"),
                popup_obj_num: extract_ref_obj_num(&entry.dict, "/Popup"),
                irt_obj_num: extract_ref_obj_num(&entry.dict, "/IRT"),
                is_popup: subtype.as_deref() == Some("/Popup"),
                is_widget: subtype.as_deref() == Some("/Widget"),
            },
        );
    }
    let kids_links: Vec<(u32, u32)> = map
        .iter()
        .flat_map(|(&parent_id, node)| {
            get_dict_entry_value(&node.dict, "/Kids")
                .filter(|v| v.starts_with('['))
                .map_or_else(Vec::new, |v| {
                    scan_pdf_references(&v)
                        .into_iter()
                        .map(|child| (parent_id, child))
                        .collect()
                })
        })
        .collect();
    for (parent_id, child_id) in kids_links {
        if let Some(child) = map.get_mut(&child_id)
            && child.parent_obj_num.is_none()
        {
            child.parent_obj_num = Some(parent_id);
        }
    }
    map
}

pub(super) fn resolve_full_field_name(obj_num: u32, nodes: &BTreeMap<u32, AnnotNode>) -> String {
    let mut parts = Vec::new();
    let mut visited = BTreeSet::new();
    let mut cur = Some(obj_num);
    while let Some(id) = cur {
        if !visited.insert(id) {
            break;
        }
        let Some(node) = nodes.get(&id) else {
            break;
        };
        if let Some(ref name) = node.local_name
            && !name.is_empty()
        {
            parts.push(name.as_str());
        }
        cur = node.parent_obj_num;
    }
    parts.reverse();
    parts.join(".")
}

fn collect_page_annot_refs(nodes: &BTreeMap<u32, AnnotNode>) -> BTreeSet<u32> {
    let mut refs = BTreeSet::new();
    for node in nodes.values() {
        for span in scan_dict_spans(&node.dict) {
            if span.decoded_key == "/Annots" {
                let raw = dict_value_slice(&node.dict, &span);
                if raw.trim().starts_with('[') {
                    refs.extend(scan_pdf_references(&raw));
                }
            }
        }
    }
    refs
}

fn filter_ref_array_text(array_text: &str, drop_ids: &BTreeSet<u32>) -> String {
    let Some(items) = split_balanced_array_items(array_text) else {
        return array_text.to_string();
    };
    let kept: Vec<String> = items
        .into_iter()
        .filter(|it| parse_single_ref(it).is_none_or(|r| !drop_ids.contains(&r)))
        .collect();
    format!("[ {} ]", kept.join(" "))
}

fn remove_refs_from_array_key(dict: &str, key: &str, drop_ids: &BTreeSet<u32>) -> String {
    let bytes = string_to_latin1(dict);
    let (mut out, mut cursor, mut changed) = (Vec::with_capacity(bytes.len()), 0usize, false);
    for span in scan_dict_spans(dict) {
        let trimmed = latin1_to_string(&bytes[span.val_start..span.val_end]);
        let t = trimmed.trim();
        let next_val = if span.decoded_key == key && t.starts_with('[') {
            Some(filter_ref_array_text(t, drop_ids))
        } else if t.starts_with("<<") && t.ends_with(">>") {
            let n = remove_refs_from_array_key(t, key, drop_ids);
            (n != t).then_some(n)
        } else {
            None
        };
        if let Some(rep) = next_val
            && rep != t
        {
            out.extend_from_slice(&bytes[cursor..span.val_start]);
            out.extend_from_slice(&string_to_latin1(&rep));
            cursor = span.val_end;
            changed = true;
        }
    }
    if !changed {
        return dict.to_string();
    }
    out.extend_from_slice(&bytes[cursor..]);
    latin1_to_string(&out)
}

fn strip_removed_refs(
    dict: &str,
    obj_num: u32,
    removed: &BTreeSet<u32>,
    indirect_array_owners: &BTreeSet<u32>,
    struct_owners: &StructScrubOwners,
) -> String {
    let mut out = dict.to_string();
    for key in ["/Annots", "/Fields", "/Kids"] {
        if out.contains(key) {
            out = remove_refs_from_array_key(&out, key, removed);
        }
    }
    if indirect_array_owners.contains(&obj_num)
        && !removed.is_empty()
        && out.trim().starts_with('[')
    {
        out = filter_ref_array_text(&out, removed);
    }
    if out.contains("/OBJR")
        && let Some(obj_ref) = extract_ref_obj_num(&out, "/Obj")
        && removed.contains(&obj_ref)
    {
        out = strip_balanced_dict_entry(&out, "/Obj").0;
    }
    out = scrub_struct_elem_and_parent_tree_refs(&out, obj_num, removed, struct_owners);
    for link_key in ["/Popup", "/IRT"] {
        if let Some(link_ref) = extract_ref_obj_num(&out, link_key)
            && removed.contains(&link_ref)
        {
            out = strip_balanced_dict_entry(&out, link_key).0;
        }
    }
    out
}

pub(crate) struct AnnotScrubResult {
    pub(crate) scrubbed_objects: usize,
    pub(crate) changed: bool,
    pub(crate) removed_obj_nums: BTreeSet<u32>,
}

fn apply_annot_node_scrubs(
    entries: &mut BTreeMap<u32, PdfObjEntry>,
    nodes: &BTreeMap<u32, AnnotNode>,
    removed: &BTreeSet<u32>,
    scrubbed_fields: &BTreeSet<u32>,
    struct_owners: &StructScrubOwners,
) -> usize {
    let mut indirect_array_owners = BTreeSet::new();
    for node in nodes.values() {
        for key in ["/Annots", "/Fields", "/Kids"] {
            if let Some(r) = extract_ref_obj_num(&node.dict, key) {
                indirect_array_owners.insert(r);
            }
        }
    }
    let mut scrubbed_objects = 0usize;
    for (&obj_num, node) in nodes {
        if removed.contains(&obj_num) {
            entries.insert(
                obj_num,
                PdfObjEntry {
                    obj_num,
                    gen_num: node.gen_num,
                    dict: "<< >>".to_string(),
                    stream: None,
                },
            );
            scrubbed_objects += 1;
            continue;
        }
        let mut dict = node.dict.clone();
        let mut changed = false;
        if scrubbed_fields.contains(&obj_num) {
            for key in SCRUB_FIELD_KEYS {
                let (next, rem) = strip_balanced_dict_entry(&dict, key);
                if rem > 0 {
                    dict = next;
                    changed = true;
                }
            }
        }
        let cleaned = strip_removed_refs(
            &dict,
            obj_num,
            removed,
            &indirect_array_owners,
            struct_owners,
        );
        if cleaned != dict {
            dict = cleaned;
            changed = true;
        }
        if changed {
            scrubbed_objects += 1;
            entries.insert(
                obj_num,
                PdfObjEntry {
                    obj_num,
                    gen_num: node.gen_num,
                    dict,
                    stream: node.stream.clone(),
                },
            );
        }
    }
    scrubbed_objects
}

pub(crate) fn scrub_annots_in_place(
    entries: &mut BTreeMap<u32, PdfObjEntry>,
    field_names: &BTreeSet<String>,
    annot_names: &BTreeSet<String>,
    prune_unreachable: bool,
) -> AnnotScrubResult {
    let nodes = build_annot_node_map(entries);
    let page_annot_refs = if field_names.is_empty() {
        BTreeSet::new()
    } else {
        collect_page_annot_refs(&nodes)
    };
    let mut removed = BTreeSet::new();
    let mut scrubbed_fields = BTreeSet::new();
    for (&obj_num, node) in &nodes {
        if let Some(ref nm) = node.nm
            && !nm.is_empty()
            && annot_names.contains(nm)
        {
            removed.insert(obj_num);
        }
        let full_name = resolve_full_field_name(obj_num, &nodes);
        if !full_name.is_empty() && field_names.contains(&full_name) {
            scrubbed_fields.insert(obj_num);
            if node.is_widget {
                removed.insert(obj_num);
            }
            continue;
        }
        if !field_names.is_empty()
            && node.is_widget
            && node.local_name.as_deref() == Some("")
            && node.nm.as_deref().unwrap_or("").is_empty()
            && !page_annot_refs.contains(&obj_num)
        {
            removed.insert(obj_num);
        }
    }
    expand_linked_targets(&nodes, &mut removed);
    let struct_owners =
        collect_detached_annot_and_objr_targets(&nodes, &mut removed, prune_unreachable);
    if removed.is_empty() && scrubbed_fields.is_empty() && !prune_unreachable {
        return AnnotScrubResult {
            scrubbed_objects: 0,
            changed: false,
            removed_obj_nums: removed,
        };
    }
    let scrubbed_objects =
        apply_annot_node_scrubs(entries, &nodes, &removed, &scrubbed_fields, &struct_owners);
    AnnotScrubResult {
        scrubbed_objects,
        changed: scrubbed_objects > 0,
        removed_obj_nums: removed,
    }
}
