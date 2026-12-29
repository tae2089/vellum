//! Query-term extraction and privacy-safe matching for remaining-location scans (#3966).

use std::collections::BTreeSet;

use serde::Serialize;

use super::dict_scan::{
    dict_value_slice, get_dict_entry_value, scan_dict_spans, scan_pdf_references,
};
use super::meta_side_helpers::is_pdf_string_token;
use super::text_scrub::{decode_pdf_metadata_string, find_token_spans_with_boundary};
use super::unpack::PdfObjEntry;
use crate::pdf_type3_redact::pdf_parse::parse_ref_num;

const DEFAULT_LABELS: &[&str] = &[
    "이름",
    "성명",
    "연락처",
    "전화",
    "전화번호",
    "휴대폰",
    "이메일",
    "주소",
    "생년월일",
    "주민등록번호",
    "소속",
    "부서",
    "직책",
    "제목",
    "작성자",
    "날짜",
    "비고",
    "name",
    "email",
    "e-mail",
    "phone",
    "tel",
    "mobile",
    "contact",
    "address",
    "title",
    "author",
    "date",
    "department",
    "note",
    "notes",
];

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemainingLocation {
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_index: Option<u32>,
}

fn strip_short_label_prefix(line: &str) -> &str {
    for sep in [':', '：'] {
        if let Some(pos) = line.find(sep) {
            let prefix = line[..pos].trim();
            if !prefix.is_empty()
                && prefix.chars().count() <= 12
                && !prefix.contains('@')
                && !line.contains("://")
            {
                return line[pos + sep.len_utf8()..].trim();
            }
        }
    }
    line.trim()
}

fn is_split_delim(ch: char) -> bool {
    ch.is_whitespace()
        || matches!(
            ch,
            ',' | ';' | '(' | ')' | '[' | ']' | '{' | '}' | '<' | '>' | '"' | '\'' | '|'
        )
}

pub(crate) fn extract_remaining_query_terms(
    raw_tokens: &[String],
    exclude_terms: &[String],
) -> Vec<String> {
    let default_labels: BTreeSet<&str> = DEFAULT_LABELS.iter().copied().collect();
    let excludes: BTreeSet<String> = exclude_terms
        .iter()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let mut non_labels = BTreeSet::new();
    let mut all_terms = BTreeSet::new();

    for raw in raw_tokens {
        for line in raw.lines() {
            let body = strip_short_label_prefix(line);
            for part in body.split(is_split_delim) {
                let tok = part.trim_matches(|c: char| matches!(c, '.' | ':' | '：' | '/'));
                if tok.is_empty() {
                    continue;
                }
                let lower = tok.to_lowercase();
                if excludes.contains(&lower) {
                    continue;
                }
                let char_len = tok.chars().count();
                let non_ascii = !tok.is_ascii();
                if (non_ascii && char_len >= 2) || (!non_ascii && char_len >= 3) {
                    all_terms.insert(tok.to_string());
                    if !default_labels.contains(lower.as_str()) {
                        non_labels.insert(tok.to_string());
                    }
                }
            }
        }
    }
    if non_labels.is_empty() {
        all_terms.into_iter().collect()
    } else {
        non_labels.into_iter().collect()
    }
}

pub(crate) fn text_matches_query_terms(text: &str, terms: &[String]) -> bool {
    if text.is_empty() || terms.is_empty() {
        return false;
    }
    let compact_hay: String = text
        .chars()
        .filter(|c| !c.is_whitespace())
        .flat_map(char::to_lowercase)
        .collect();
    for term in terms {
        if !find_token_spans_with_boundary(text, term).is_empty() {
            return true;
        }
        let compact_term: String = term
            .chars()
            .filter(|c| !c.is_whitespace())
            .flat_map(char::to_lowercase)
            .collect();
        let len = compact_term.chars().count();
        let non_ascii = !compact_term.is_ascii();
        if ((non_ascii && len >= 2) || len >= 4) && compact_hay.contains(&compact_term) {
            return true;
        }
    }
    false
}

pub(crate) fn collect_ordered_pages(
    entries: &std::collections::BTreeMap<u32, PdfObjEntry>,
    root_id: u32,
) -> Vec<u32> {
    let mut pages = Vec::new();
    let mut seen = BTreeSet::new();
    let catalog = entries.get(&root_id).map_or("", |e| e.dict.as_str());
    let Some(pages_root) = get_dict_entry_value(catalog, "/Pages").and_then(|v| parse_ref_num(&v))
    else {
        return pages;
    };
    let mut stack = vec![pages_root];
    while let Some(id) = stack.pop() {
        if !seen.insert(id) {
            continue;
        }
        let Some(entry) = entries.get(&id) else {
            continue;
        };
        if get_dict_entry_value(&entry.dict, "/Type").as_deref() == Some("/Page") {
            pages.push(id);
            continue;
        }
        if let Some(kids) = get_dict_entry_value(&entry.dict, "/Kids") {
            for kid in scan_pdf_references(&kids).into_iter().rev() {
                if !seen.contains(&kid) {
                    stack.push(kid);
                }
            }
        }
    }
    pages
}

fn append_subdict_strings(
    dict_text: &str,
    entries: &std::collections::BTreeMap<u32, PdfObjEntry>,
    out: &mut String,
) {
    for span in scan_dict_spans(dict_text) {
        let raw = dict_value_slice(dict_text, &span);
        let resolved = parse_ref_num(&raw)
            .and_then(|id| entries.get(&id))
            .map_or(raw.as_str(), |e| e.dict.as_str());
        if is_pdf_string_token(resolved) {
            out.push(' ');
            out.push_str(&decode_pdf_metadata_string(resolved));
        }
    }
}

pub(crate) fn decode_dict_value_text(
    dict: &str,
    keys: &[&str],
    entries: &std::collections::BTreeMap<u32, PdfObjEntry>,
) -> String {
    let mut out = String::new();
    for &key in keys {
        let Some(raw) = get_dict_entry_value(dict, key) else {
            continue;
        };
        let resolved = parse_ref_num(&raw)
            .and_then(|id| entries.get(&id))
            .map_or(raw.as_str(), |e| e.dict.as_str());
        out.push(' ');
        if is_pdf_string_token(resolved) {
            out.push_str(&decode_pdf_metadata_string(resolved));
        } else {
            out.push_str(resolved);
            if resolved.trim_start().starts_with("<<") {
                append_subdict_strings(resolved, entries, &mut out);
            }
        }
    }
    out
}

pub(crate) fn extract_widget_text(
    dict: &str,
    entries: &std::collections::BTreeMap<u32, PdfObjEntry>,
    visited: &mut BTreeSet<u32>,
) -> String {
    let mut text = decode_dict_value_text(
        dict,
        &["/V", "/DV", "/TU", "/TM", "/Contents", "/RC"],
        entries,
    );
    if let Some(parent_id) = get_dict_entry_value(dict, "/Parent").and_then(|v| parse_ref_num(&v))
        && visited.insert(parent_id)
        && let Some(parent) = entries.get(&parent_id)
    {
        text.push(' ');
        text.push_str(&extract_widget_text(&parent.dict, entries, visited));
    }
    text
}

pub(crate) fn resolve_dest_page(
    dict: &str,
    entries: &std::collections::BTreeMap<u32, PdfObjEntry>,
    page_idx: &std::collections::BTreeMap<u32, u32>,
) -> Option<u32> {
    let dest = get_dict_entry_value(dict, "/Dest").or_else(|| {
        let a_raw = get_dict_entry_value(dict, "/A")?;
        let a_dict = parse_ref_num(&a_raw)
            .and_then(|id| entries.get(&id))
            .map_or(a_raw.as_str(), |e| e.dict.as_str());
        (get_dict_entry_value(a_dict, "/S").as_deref() == Some("/GoTo"))
            .then(|| get_dict_entry_value(a_dict, "/D"))
            .flatten()
    })?;
    scan_pdf_references(&dest)
        .into_iter()
        .find_map(|r| page_idx.get(&r).copied())
}
