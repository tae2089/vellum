//! `/ToUnicode` CMap reader and hex string decoding for redaction integrity verification.
//! Supports `begincodespacerange` byte widths (1..=4) and multi-character UTF-16BE targets (#4047).

use std::collections::{BTreeMap, BTreeSet};

use crate::pdf_type3_redact::pdf_parse::latin1_to_string;

use super::dict_scan::{get_dict_entry_value, parse_single_ref};
use super::stream_filters::decode_pdf_stream_with_dicts;
use super::text_scrub::{decode_utf16_be, decode_utf16_le, parse_hex_bytes};

const MAX_CMAP_BYTES: usize = 16 * 1024 * 1024;
const MAX_CMAP_ENTRIES: usize = 1_048_576;

#[derive(Debug, Clone, Default)]
pub(crate) struct CMapTable {
    pub(crate) codespaces: Vec<(usize, u32, u32)>,
    pub(crate) map: BTreeMap<(usize, u32), String>,
}

pub(crate) struct FontRegistry {
    pub(crate) cmaps_by_obj: BTreeMap<u32, CMapTable>,
    pub(crate) unmapped_cid_objs: BTreeSet<u32>,
    pub(crate) all_cmaps: Vec<CMapTable>,
}

fn parse_unicode_string(hex: &str) -> Option<String> {
    if hex.is_empty() || !hex.len().is_multiple_of(2) {
        return None;
    }
    if hex.len() <= 4 {
        let cp = u32::from_str_radix(hex, 16).ok()?;
        return char::from_u32(cp).map(|c| c.to_string());
    }
    let bytes = parse_hex_bytes(hex);
    if bytes.is_empty() || !bytes.len().is_multiple_of(2) {
        return None;
    }
    let s = decode_utf16_be(&bytes);
    (!s.is_empty()).then_some(s)
}

fn tokenize_cmap(text: &str) -> Vec<String> {
    let bytes = text.as_bytes();
    let mut toks = Vec::new();
    let mut i = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b'%' => {
                while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
                    i += 1;
                }
            }
            b'<' => {
                let Some(rel) = bytes[i + 1..].iter().position(|&b| b == b'>') else {
                    break;
                };
                let mut hex: String = bytes[i + 1..i + 1 + rel]
                    .iter()
                    .filter(|b| !b.is_ascii_whitespace())
                    .map(|&b| char::from(b))
                    .collect();
                if !hex.is_empty() {
                    if !hex.len().is_multiple_of(2) {
                        hex.push('0');
                    }
                    toks.push(hex);
                }
                i += 2 + rel;
            }
            b'[' | b']' => {
                toks.push(char::from(bytes[i]).to_string());
                i += 1;
            }
            b if b.is_ascii_alphabetic() => {
                let start = i;
                while i < bytes.len() && bytes[i].is_ascii_alphanumeric() {
                    i += 1;
                }
                let word = &text[start..i];
                if matches!(
                    word,
                    "begincodespacerange"
                        | "endcodespacerange"
                        | "beginbfchar"
                        | "endbfchar"
                        | "beginbfrange"
                        | "endbfrange"
                ) {
                    toks.push(word.to_string());
                }
            }
            _ => i += 1,
        }
    }
    toks
}

fn assign_cmap_range(
    out: &mut BTreeMap<(usize, u32), String>,
    byte_len: usize,
    first: u32,
    last: u32,
    target: &str,
) {
    let Some(base_str) = parse_unicode_string(target) else {
        return;
    };
    if first == last {
        out.insert((byte_len, first), base_str);
        return;
    }
    let mut chars = base_str.chars();
    let (Some(first_ch), None) = (chars.next(), chars.next()) else {
        out.insert((byte_len, first), base_str);
        return;
    };
    let start_cp = u32::from(first_ch);
    for code in first..=last {
        let cp = start_cp.saturating_add(code - first);
        if cp > 0x10_ffff {
            break;
        }
        if let Some(ch) = char::from_u32(cp) {
            out.insert((byte_len, code), ch.to_string());
        }
    }
}

fn parse_cmap(bytes: &[u8], total_entries: &mut usize) -> Option<CMapTable> {
    let toks = tokenize_cmap(&latin1_to_string(bytes));
    let mut table = CMapTable::default();
    let mut i = 0usize;
    while i < toks.len() {
        let kw = toks[i].as_str();
        i += 1;
        if kw == "begincodespacerange" {
            while i + 1 < toks.len() && !toks[i].starts_with("end") {
                let len = toks[i].len() / 2;
                let (Ok(lo), Ok(hi)) = (
                    u32::from_str_radix(&toks[i], 16),
                    u32::from_str_radix(&toks[i + 1], 16),
                ) else {
                    break;
                };
                if (1..=4).contains(&len) {
                    table.codespaces.push((len, lo, hi));
                }
                i += 2;
            }
            continue;
        }
        let is_range = match kw {
            "beginbfchar" => false,
            "beginbfrange" => true,
            _ => continue,
        };
        while i < toks.len() && !toks[i].starts_with("end") {
            let byte_len = (toks[i].len() / 2).clamp(1, 4);
            let Ok(first) = u32::from_str_radix(&toks[i], 16) else {
                break;
            };
            i += 1;
            let last = if is_range {
                let Some(end_tok) = toks.get(i) else {
                    break;
                };
                let Ok(v) = u32::from_str_radix(end_tok, 16) else {
                    break;
                };
                i += 1;
                v
            } else {
                first
            };
            *total_entries = total_entries
                .saturating_add(usize::try_from(last.saturating_sub(first)).unwrap_or(0) + 1);
            if *total_entries > MAX_CMAP_ENTRIES {
                return None;
            }
            let Some(target) = toks.get(i) else {
                break;
            };
            i += 1;
            if target == "[" {
                let mut code = first;
                while i < toks.len() && toks[i] != "]" {
                    if code <= last {
                        assign_cmap_range(&mut table.map, byte_len, code, code, &toks[i]);
                    }
                    code = code.saturating_add(1);
                    i += 1;
                }
                if toks.get(i).is_some_and(|t| t == "]") {
                    i += 1;
                }
            } else {
                assign_cmap_range(&mut table.map, byte_len, first, last, target);
            }
        }
    }
    (!table.map.is_empty()).then_some(table)
}

pub(crate) fn build_font_registry(
    dicts: &BTreeMap<u32, String>,
    streams: &BTreeMap<u32, &[u8]>,
) -> FontRegistry {
    let mut cmaps_by_obj = BTreeMap::new();
    let mut unmapped_cid_objs = BTreeSet::new();
    let mut all_cmaps = Vec::new();
    let mut total_entries = 0usize;

    for (&obj_id, dict) in dicts {
        if get_dict_entry_value(dict, "/Type").as_deref() != Some("/Font") {
            continue;
        }
        let cmap_opt = get_dict_entry_value(dict, "/ToUnicode")
            .and_then(|v| parse_single_ref(&v))
            .and_then(|cid_id| {
                let raw = *streams.get(&cid_id)?;
                let c_dict = dicts.get(&cid_id)?;
                let decoded =
                    decode_pdf_stream_with_dicts(c_dict, raw, Some(dicts), MAX_CMAP_BYTES)?;
                parse_cmap(&decoded, &mut total_entries)
            });
        if let Some(cmap) = cmap_opt {
            all_cmaps.push(cmap.clone());
            cmaps_by_obj.insert(obj_id, cmap);
        } else if matches!(
            get_dict_entry_value(dict, "/Encoding").as_deref(),
            Some("/Identity-H" | "/Identity-V")
        ) || get_dict_entry_value(dict, "/Subtype").as_deref() == Some("/Type0")
        {
            unmapped_cid_objs.insert(obj_id);
        }
    }
    FontRegistry {
        cmaps_by_obj,
        unmapped_cid_objs,
        all_cmaps,
    }
}

pub(crate) fn push_hex_candidates(hex_inner: &str, corpus: &mut Vec<String>) -> Option<Vec<u8>> {
    let compact: String = hex_inner
        .chars()
        .filter(|c| !c.is_ascii_whitespace())
        .collect();
    if compact.is_empty() || !compact.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let bytes = parse_hex_bytes(&compact);
    if bytes.starts_with(&[0xfe, 0xff]) {
        corpus.push(decode_utf16_be(&bytes[2..]));
        return Some(bytes);
    }
    if bytes.starts_with(&[0xff, 0xfe]) {
        corpus.push(decode_utf16_le(&bytes[2..]));
        return Some(bytes);
    }
    if bytes.starts_with(&[0xef, 0xbb, 0xbf]) {
        corpus.push(String::from_utf8_lossy(&bytes[3..]).into_owned());
        return Some(bytes);
    }
    corpus.push(latin1_to_string(&bytes));
    if let Ok(s) = std::str::from_utf8(&bytes) {
        corpus.push(s.to_string());
    }
    if bytes.len() >= 2 && bytes.len().is_multiple_of(2) {
        corpus.push(decode_utf16_be(&bytes));
    }
    Some(bytes)
}

fn read_be_code(slice: &[u8]) -> u32 {
    slice.iter().fold(0u32, |acc, &b| (acc << 8) | u32::from(b))
}

pub(crate) fn decode_with_cmap(bytes: &[u8], cmap: &CMapTable) -> Option<String> {
    if bytes.is_empty() {
        return None;
    }
    let (mut out, mut hits, mut pos) = (String::new(), 0usize, 0usize);
    if !cmap.codespaces.is_empty() {
        while pos < bytes.len() {
            let matched = cmap.codespaces.iter().find_map(|&(len, lo, hi)| {
                let slice = bytes.get(pos..pos + len)?;
                let code = read_be_code(slice);
                (code >= lo && code <= hi).then_some((len, code))
            });
            if let Some((len, code)) = matched {
                if let Some(s) = cmap.map.get(&(len, code)) {
                    out.push_str(s);
                    hits += 1;
                }
                pos += len;
            } else {
                pos += 1;
            }
        }
        return (hits > 0).then_some(out);
    }
    if bytes.len().is_multiple_of(2) {
        for &[hi, lo] in bytes.as_chunks::<2>().0 {
            let code = u32::from(u16::from_be_bytes([hi, lo]));
            if let Some(s) = cmap.map.get(&(2, code)) {
                out.push_str(s);
                hits += 1;
            }
        }
        if hits > 0 {
            return Some(out);
        }
    }
    for &b in bytes {
        if let Some(s) = cmap.map.get(&(1, u32::from(b))) {
            out.push_str(s);
            hits += 1;
        }
    }
    (hits > 0).then_some(out)
}
