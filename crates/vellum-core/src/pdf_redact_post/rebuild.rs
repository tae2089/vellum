//! Pure-Rust classic-xref PDF serializer and reachability filter for post-redaction rebuilds.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;

use crate::pdf_type3_redact::pdf_parse::string_to_latin1;

use super::annot_scrub::{SCRUB_FIELD_KEYS, build_annot_node_map, resolve_full_field_name};
use super::dict_scan::{scan_pdf_references, strip_balanced_dict_entry};
use super::unpack::PdfObjEntry;

const PDF_HEADER: &[u8] = b"%PDF-1.7\n%\xE2\xE3\xCF\xD3\n";

pub(crate) fn filter_reachable(
    entries: &BTreeMap<u32, PdfObjEntry>,
    roots: &[u32],
) -> BTreeSet<u32> {
    let mut visited = BTreeSet::new();
    let mut queue: Vec<u32> = roots.iter().copied().filter(|&r| r > 0).collect();
    while let Some(id) = queue.pop() {
        if !visited.insert(id) {
            continue;
        }
        let Some(entry) = entries.get(&id) else {
            continue;
        };
        for target in scan_pdf_references(&entry.dict) {
            if !visited.contains(&target) {
                queue.push(target);
            }
        }
    }
    visited
}

pub(crate) fn rebuild_classic_pdf(
    entries: &BTreeMap<u32, PdfObjEntry>,
    order: &[u32],
    root_obj_num: u32,
    info_obj_num: u32,
) -> Vec<u8> {
    let mut out = PDF_HEADER.to_vec();
    let mut offsets: BTreeMap<u32, usize> = BTreeMap::new();
    let mut gens: BTreeMap<u32, u16> = BTreeMap::new();
    let mut max_id = root_obj_num;
    for &id in order {
        let Some(entry) = entries.get(&id) else {
            continue;
        };
        max_id = max_id.max(id);
        offsets.insert(id, out.len());
        gens.insert(id, entry.gen_num);
        if let Some(ref stm) = entry.stream {
            let (stripped, _) = strip_balanced_dict_entry(&entry.dict, "/Length");
            let final_dict = stripped.rfind(">>").map_or_else(
                || stripped.clone(),
                |pos| {
                    format!(
                        "{} /Length {} {}",
                        &stripped[..pos],
                        stm.len(),
                        &stripped[pos..]
                    )
                },
            );
            out.extend_from_slice(&string_to_latin1(&format!(
                "{id} {} obj\n{final_dict}\nstream\n",
                entry.gen_num
            )));
            out.extend_from_slice(stm);
            out.extend_from_slice(b"\nendstream\nendobj\n");
        } else {
            out.extend_from_slice(&string_to_latin1(&format!(
                "{id} {} obj\n{}\nendobj\n",
                entry.gen_num, entry.dict
            )));
        }
    }
    let xref_offset = out.len();
    let mut xref = format!("xref\n0 {}\n0000000000 65535 f \n", max_id + 1);
    for id in 1..=max_id {
        if let Some(&off) = offsets.get(&id) {
            let gen_num = gens.get(&id).copied().unwrap_or(0);
            let _ = writeln!(xref, "{off:010} {gen_num:05} n ");
        } else {
            xref.push_str("0000000000 65535 f \n");
        }
    }
    let root_gen = gens.get(&root_obj_num).copied().unwrap_or(0);
    let info_part = if info_obj_num > 0 {
        let info_gen = gens.get(&info_obj_num).copied().unwrap_or(0);
        format!(" /Info {info_obj_num} {info_gen} R")
    } else {
        String::new()
    };
    let _ = write!(
        xref,
        "trailer\n<< /Size {} /Root {root_obj_num} {root_gen} R{info_part} >>\nstartxref\n{xref_offset}\n%%EOF\n",
        max_id + 1
    );
    out.extend_from_slice(xref.as_bytes());
    out
}

pub(crate) fn verify_cleaned_annot_map(
    entries: &BTreeMap<u32, PdfObjEntry>,
    field_names: &BTreeSet<String>,
    annot_names: &BTreeSet<String>,
    removed_obj_nums: &BTreeSet<u32>,
) -> Result<(), String> {
    let nodes = build_annot_node_map(entries);
    for &removed_id in removed_obj_nums {
        if nodes.contains_key(&removed_id) {
            return Err(format!(
                "Redaction verification failed: removed annotation object {removed_id} remained in saved PDF."
            ));
        }
    }
    for (&obj_num, node) in &nodes {
        if let Some(ref nm) = node.nm
            && !nm.is_empty()
            && annot_names.contains(nm)
        {
            return Err(format!(
                "Redaction verification failed: annotation \"{nm}\" remained in object {obj_num}."
            ));
        }
        let full_name = resolve_full_field_name(obj_num, &nodes);
        if !full_name.is_empty() && field_names.contains(&full_name) {
            for key in SCRUB_FIELD_KEYS {
                if strip_balanced_dict_entry(&node.dict, key).1 > 0 {
                    return Err(format!(
                        "Redaction verification failed: field \"{full_name}\" retained {key} in object {obj_num}."
                    ));
                }
            }
        }
        let dangling_link = node
            .popup_obj_num
            .is_some_and(|p| removed_obj_nums.contains(&p))
            || node
                .irt_obj_num
                .is_some_and(|r| removed_obj_nums.contains(&r))
            || (node.is_popup
                && node
                    .parent_obj_num
                    .is_some_and(|p| removed_obj_nums.contains(&p)));
        if dangling_link {
            return Err(format!(
                "Redaction verification failed: object {obj_num} kept a link to a redacted annotation."
            ));
        }
        if !removed_obj_nums.is_empty() {
            for target in scan_pdf_references(&node.dict) {
                if removed_obj_nums.contains(&target) {
                    return Err(format!(
                        "Redaction verification failed: object {obj_num} kept a reference to removed object {target}."
                    ));
                }
            }
        }
    }
    Ok(())
}
