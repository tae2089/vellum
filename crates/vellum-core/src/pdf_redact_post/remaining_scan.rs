//! Privacy-safe remaining-location scanner for unredacted PDF notes, form fields,
//! links, bookmarks, and embedded attachments (#3966). Never emits redacted text.

use std::collections::{BTreeMap, BTreeSet};

use crate::pdf_type3_redact::pdf_parse::{latin1_to_string, parse_ref_num};
use crate::zlib_inflate::zlib_inflate;

use super::dict_scan::{
    dict_value_slice, get_dict_entry_value, scan_dict_spans, scan_pdf_references,
};
use super::pattern_scan::scan_remaining_patterns;
use super::remaining_terms::{
    collect_ordered_pages, decode_dict_value_text, extract_remaining_query_terms,
    extract_widget_text, resolve_dest_page, text_matches_query_terms,
};
use super::text_scrub::{decode_utf16_be, decode_utf16_le};
use super::unpack::PdfObjEntry;

pub use super::remaining_terms::RemainingLocation;

const MAX_ATT_INFLATE_BYTES: usize = 8 * 1024 * 1024;

fn inspect_attachment_stream(entry: &PdfObjEntry, terms: &[String]) -> bool {
    let Some(raw_stm) = entry.stream.as_deref() else {
        return false;
    };
    let filter = get_dict_entry_value(&entry.dict, "/Filter");
    let decoded = match filter.as_deref() {
        None => raw_stm.to_vec(),
        Some("/FlateDecode" | "[/FlateDecode]" | "/Fl" | "[/Fl]") => {
            let Ok(v) = zlib_inflate(raw_stm, MAX_ATT_INFLATE_BYTES) else {
                return true;
            };
            v
        }
        Some(_) => return true,
    };
    if decoded.starts_with(&[0xfe, 0xff]) {
        return text_matches_query_terms(&decode_utf16_be(&decoded[2..]), terms);
    }
    if decoded.starts_with(&[0xff, 0xfe]) {
        return text_matches_query_terms(&decode_utf16_le(&decoded[2..]), terms);
    }
    if decoded.contains(&0) {
        return true;
    }
    std::str::from_utf8(&decoded).map_or_else(
        |_| text_matches_query_terms(&latin1_to_string(&decoded), terms),
        |s| text_matches_query_terms(s, terms),
    )
}

fn filespec_matches_or_binary(
    dict: &str,
    entries: &BTreeMap<u32, PdfObjEntry>,
    terms: &[String],
    seen_att: &mut BTreeSet<u32>,
) -> bool {
    let name_text = decode_dict_value_text(dict, &["/F", "/UF", "/DOS", "/Mac", "/Unix"], entries);
    if text_matches_query_terms(&name_text, terms) {
        return true;
    }
    let Some(ef_raw) = get_dict_entry_value(dict, "/EF") else {
        return false;
    };
    let ef_dict = parse_ref_num(&ef_raw)
        .and_then(|id| entries.get(&id))
        .map_or(ef_raw.as_str(), |e| e.dict.as_str());
    for span in scan_dict_spans(ef_dict) {
        if let Some(id) = parse_ref_num(&dict_value_slice(ef_dict, &span))
            && let Some(stm_entry) = entries.get(&id)
        {
            seen_att.insert(id);
            if inspect_attachment_stream(stm_entry, terms) {
                return true;
            }
        }
    }
    false
}

fn scan_single_annot(
    aid: u32,
    page_i: u32,
    entries: &BTreeMap<u32, PdfObjEntry>,
    terms: &[String],
    out: &mut BTreeSet<RemainingLocation>,
    seen_widgets: &mut BTreeSet<u32>,
    seen_att: &mut BTreeSet<u32>,
) {
    let Some(annot) = entries.get(&aid) else {
        return;
    };
    let (kind, hit) = match get_dict_entry_value(&annot.dict, "/Subtype").as_deref() {
        Some("/Link") => (
            "link",
            text_matches_query_terms(
                &decode_dict_value_text(&annot.dict, &["/A", "/Contents", "/TU"], entries),
                terms,
            ),
        ),
        Some("/Widget") => {
            seen_widgets.insert(aid);
            let mut vis = BTreeSet::from([aid]);
            (
                "field",
                text_matches_query_terms(
                    &extract_widget_text(&annot.dict, entries, &mut vis),
                    terms,
                ),
            )
        }
        Some("/FileAttachment") => {
            let mut matched = text_matches_query_terms(
                &decode_dict_value_text(&annot.dict, &["/Contents", "/T", "/Subj"], entries),
                terms,
            );
            if let Some(fs_raw) = get_dict_entry_value(&annot.dict, "/FS") {
                let fs_id = parse_ref_num(&fs_raw);
                if let Some(id) = fs_id {
                    seen_att.insert(id);
                }
                let fs_dict = fs_id
                    .and_then(|id| entries.get(&id))
                    .map_or(fs_raw.as_str(), |e| e.dict.as_str());
                matched |= filespec_matches_or_binary(fs_dict, entries, terms, seen_att);
            }
            ("attachment", matched)
        }
        _ => {
            let mut note_txt =
                decode_dict_value_text(&annot.dict, &["/Contents", "/RC", "/Subj", "/T"], entries);
            if let Some(popup_id) =
                get_dict_entry_value(&annot.dict, "/Popup").and_then(|v| parse_ref_num(&v))
                && let Some(popup) = entries.get(&popup_id)
            {
                note_txt.push(' ');
                note_txt.push_str(&decode_dict_value_text(
                    &popup.dict,
                    &["/Contents", "/RC", "/Subj", "/T"],
                    entries,
                ));
            }
            ("note", text_matches_query_terms(&note_txt, terms))
        }
    };
    if hit {
        out.insert(RemainingLocation {
            kind: kind.to_string(),
            page_index: Some(page_i),
        });
    }
}

fn scan_page_annots(
    pages: &[u32],
    entries: &BTreeMap<u32, PdfObjEntry>,
    terms: &[String],
    out: &mut BTreeSet<RemainingLocation>,
    seen_widgets: &mut BTreeSet<u32>,
    seen_att: &mut BTreeSet<u32>,
) {
    for (idx, &page_id) in pages.iter().enumerate() {
        let Ok(page_i) = u32::try_from(idx) else {
            continue;
        };
        let Some(annots_raw) = entries
            .get(&page_id)
            .and_then(|p| get_dict_entry_value(&p.dict, "/Annots"))
        else {
            continue;
        };
        let arr = parse_ref_num(&annots_raw)
            .and_then(|id| entries.get(&id))
            .map_or(annots_raw.as_str(), |e| e.dict.as_str());
        for aid in scan_pdf_references(arr) {
            scan_single_annot(aid, page_i, entries, terms, out, seen_widgets, seen_att);
        }
    }
}

fn scan_unattached_fields(
    catalog: &str,
    entries: &BTreeMap<u32, PdfObjEntry>,
    terms: &[String],
    seen_widgets: &BTreeSet<u32>,
    out: &mut BTreeSet<RemainingLocation>,
) {
    let Some(af_raw) = get_dict_entry_value(catalog, "/AcroForm") else {
        return;
    };
    let af_dict = parse_ref_num(&af_raw)
        .and_then(|id| entries.get(&id))
        .map_or(af_raw.as_str(), |e| e.dict.as_str());
    let Some(fields_raw) = get_dict_entry_value(af_dict, "/Fields") else {
        return;
    };
    let mut stack = scan_pdf_references(&fields_raw);
    let mut visited = BTreeSet::new();
    while let Some(id) = stack.pop() {
        if !visited.insert(id) {
            continue;
        }
        let Some(entry) = entries.get(&id) else {
            continue;
        };
        if let Some(kids) = get_dict_entry_value(&entry.dict, "/Kids") {
            let kid_refs = scan_pdf_references(&kids);
            if !kid_refs.is_empty() {
                stack.extend(kid_refs);
                continue;
            }
        }
        if seen_widgets.contains(&id) {
            continue;
        }
        let mut pvis = BTreeSet::from([id]);
        if text_matches_query_terms(&extract_widget_text(&entry.dict, entries, &mut pvis), terms) {
            out.insert(RemainingLocation {
                kind: "field".to_string(),
                page_index: None,
            });
        }
    }
}

fn scan_bookmarks(
    catalog: &str,
    entries: &BTreeMap<u32, PdfObjEntry>,
    page_idx: &BTreeMap<u32, u32>,
    terms: &[String],
    out: &mut BTreeSet<RemainingLocation>,
) {
    let Some(root) = get_dict_entry_value(catalog, "/Outlines").and_then(|v| parse_ref_num(&v))
    else {
        return;
    };
    let mut stack = vec![root];
    let mut visited = BTreeSet::new();
    while let Some(id) = stack.pop() {
        if !visited.insert(id) {
            continue;
        }
        let Some(entry) = entries.get(&id) else {
            continue;
        };
        for key in ["/First", "/Last", "/Next", "/Prev", "/Kids"] {
            if let Some(val) = get_dict_entry_value(&entry.dict, key) {
                stack.extend(scan_pdf_references(&val));
            }
        }
        let txt = decode_dict_value_text(&entry.dict, &["/Title", "/A"], entries);
        if text_matches_query_terms(&txt, terms) {
            out.insert(RemainingLocation {
                kind: "bookmark".to_string(),
                page_index: resolve_dest_page(&entry.dict, entries, page_idx),
            });
        }
    }
}

fn scan_catalog_and_fallback_attachments(
    catalog: &str,
    entries: &BTreeMap<u32, PdfObjEntry>,
    terms: &[String],
    seen_att: &mut BTreeSet<u32>,
    out: &mut BTreeSet<RemainingLocation>,
) {
    let mut att_seeds = Vec::new();
    if let Some(names_raw) = get_dict_entry_value(catalog, "/Names") {
        let names_dict = parse_ref_num(&names_raw)
            .and_then(|id| entries.get(&id))
            .map_or(names_raw.as_str(), |e| e.dict.as_str());
        if let Some(ef_raw) = get_dict_entry_value(names_dict, "/EmbeddedFiles") {
            let ef_dict = parse_ref_num(&ef_raw)
                .and_then(|id| entries.get(&id))
                .map_or(ef_raw.as_str(), |e| e.dict.as_str());
            att_seeds.extend(scan_pdf_references(ef_dict));
        }
    }
    if let Some(af_raw) = get_dict_entry_value(catalog, "/AF") {
        att_seeds.extend(scan_pdf_references(&af_raw));
    }
    let mut visited = BTreeSet::new();
    while let Some(id) = att_seeds.pop() {
        if !visited.insert(id) || seen_att.contains(&id) {
            continue;
        }
        let Some(entry) = entries.get(&id) else {
            continue;
        };
        for key in ["/Names", "/Kids"] {
            if let Some(v) = get_dict_entry_value(&entry.dict, key) {
                att_seeds.extend(scan_pdf_references(&v));
            }
        }
        if get_dict_entry_value(&entry.dict, "/EF").is_some()
            && filespec_matches_or_binary(&entry.dict, entries, terms, seen_att)
        {
            out.insert(RemainingLocation {
                kind: "attachment".to_string(),
                page_index: None,
            });
        }
    }
    for (&id, entry) in entries {
        if seen_att.contains(&id) {
            continue;
        }
        let typ = get_dict_entry_value(&entry.dict, "/Type");
        let hit = (typ.as_deref() == Some("/Filespec")
            && filespec_matches_or_binary(&entry.dict, entries, terms, seen_att))
            || (typ.as_deref() == Some("/EmbeddedFile") && inspect_attachment_stream(entry, terms));
        if hit {
            out.insert(RemainingLocation {
                kind: "attachment".to_string(),
                page_index: None,
            });
        }
    }
}

pub(crate) fn scan_remaining_locations(
    entries: &BTreeMap<u32, PdfObjEntry>,
    root_id: u32,
    raw_tokens: &[String],
    exclude_terms: &[String],
) -> Vec<RemainingLocation> {
    let terms = extract_remaining_query_terms(raw_tokens, exclude_terms);
    if terms.is_empty() || root_id == 0 {
        return Vec::new();
    }
    let pages = collect_ordered_pages(entries, root_id);
    let page_idx: BTreeMap<u32, u32> = pages
        .iter()
        .enumerate()
        .filter_map(|(i, &id)| u32::try_from(i).ok().map(|pi| (id, pi)))
        .collect();
    let catalog = entries.get(&root_id).map_or("", |e| e.dict.as_str());
    let mut out = BTreeSet::new();
    let mut seen_widgets = BTreeSet::new();
    let mut seen_att = BTreeSet::new();
    scan_page_annots(
        &pages,
        entries,
        &terms,
        &mut out,
        &mut seen_widgets,
        &mut seen_att,
    );
    scan_unattached_fields(catalog, entries, &terms, &seen_widgets, &mut out);
    scan_bookmarks(catalog, entries, &page_idx, &terms, &mut out);
    scan_catalog_and_fallback_attachments(catalog, entries, &terms, &mut seen_att, &mut out);
    scan_remaining_patterns(&pages, entries, &terms, &mut out);
    out.into_iter().collect()
}
