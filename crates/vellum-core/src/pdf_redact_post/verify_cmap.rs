//! `/ToUnicode` CMap reader and hex string decoding for redaction integrity verification.

use std::collections::{BTreeMap, BTreeSet};

use crate::pdf_type3_redact::pdf_parse::latin1_to_string;
use crate::zlib_inflate::zlib_inflate;

use super::dict_scan::{get_dict_entry_value, parse_single_ref};
use super::text_scrub::{decode_utf16_be, decode_utf16_le, parse_hex_bytes};

const MAX_CMAP_BYTES: usize = 16 * 1024 * 1024;
const MAX_CMAP_ENTRIES: usize = 1_048_576;

pub(crate) struct FontRegistry {
    pub(crate) cmaps_by_obj: BTreeMap<u32, BTreeMap<u32, char>>,
    pub(crate) unmapped_cid_objs: BTreeSet<u32>,
    pub(crate) all_cmaps: Vec<BTreeMap<u32, char>>,
}

fn parse_unicode_hex(hex: &str) -> Option<char> {
    if hex.len() <= 4 {
        return u32::from_str_radix(hex, 16).ok().and_then(char::from_u32);
    }
    if hex.len() == 8 {
        let hi = u32::from_str_radix(&hex[..4], 16).ok()?;
        let lo = u32::from_str_radix(&hex[4..], 16).ok()?;
        if (0xd800..=0xdbff).contains(&hi) && (0xdc00..=0xdfff).contains(&lo) {
            return char::from_u32(0x10000 + (hi - 0xd800) * 1024 + (lo - 0xdc00));
        }
    }
    None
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
                    "beginbfchar" | "endbfchar" | "beginbfrange" | "endbfrange"
                ) {
                    toks.push(word.to_string());
                }
            }
            _ => i += 1,
        }
    }
    toks
}

fn assign_cmap_range(out: &mut BTreeMap<u32, char>, first: u32, last: u32, target: &str) {
    let Some(base_char) = parse_unicode_hex(target) else {
        return;
    };
    let start_cp = u32::from(base_char);
    for code in first..=last {
        let cp = start_cp.saturating_add(code - first);
        if cp > 0x10_ffff {
            break;
        }
        if let Some(ch) = char::from_u32(cp) {
            out.insert(code, ch);
        }
    }
}

fn parse_cmap(bytes: &[u8], total_entries: &mut usize) -> Option<BTreeMap<u32, char>> {
    let toks = tokenize_cmap(&latin1_to_string(bytes));
    let mut out = BTreeMap::new();
    let mut i = 0usize;
    while i < toks.len() {
        let kw = toks[i].as_str();
        i += 1;
        let is_range = match kw {
            "beginbfchar" => false,
            "beginbfrange" => true,
            _ => continue,
        };
        while i < toks.len() && !toks[i].starts_with("end") {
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
                        assign_cmap_range(&mut out, code, code, &toks[i]);
                    }
                    code = code.saturating_add(1);
                    i += 1;
                }
                if toks.get(i).is_some_and(|t| t == "]") {
                    i += 1;
                }
            } else {
                assign_cmap_range(&mut out, first, last, target);
            }
        }
    }
    (!out.is_empty()).then_some(out)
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
                let is_flate = get_dict_entry_value(c_dict, "/Filter")
                    .is_some_and(|f| f.contains("/FlateDecode"));
                let decoded = if is_flate {
                    zlib_inflate(raw, MAX_CMAP_BYTES).ok()?
                } else {
                    raw.to_vec()
                };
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

pub(crate) fn decode_with_cmap(bytes: &[u8], cmap: &BTreeMap<u32, char>) -> Option<String> {
    if bytes.is_empty() {
        return None;
    }
    let mut out = String::new();
    let mut hits = 0usize;
    if bytes.len().is_multiple_of(2) {
        for &[hi, lo] in bytes.as_chunks::<2>().0 {
            let code = u32::from(u16::from_be_bytes([hi, lo]));
            if let Some(&ch) = cmap.get(&code) {
                out.push(ch);
                hits += 1;
            }
        }
        if hits > 0 {
            return Some(out);
        }
    }
    for &b in bytes {
        if let Some(&ch) = cmap.get(&u32::from(b)) {
            out.push(ch);
            hits += 1;
        }
    }
    (hits > 0).then_some(out)
}
