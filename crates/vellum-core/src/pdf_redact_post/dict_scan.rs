//! Byte-accurate PDF dictionary entry scanning, recursive balanced stripping,
//! and reference scanning matching `pdf-dict-strip.ts` and `pdf-reference-scan.ts`.

use crate::pdf_type3_redact::pdf_parse::{
    decode_name_raw, is_delim, is_ws, latin1_to_string, string_to_latin1,
};

#[derive(Debug, Clone)]
pub(crate) struct DictSpan {
    pub(crate) decoded_key: String,
    pub(crate) key_start: usize,
    pub(crate) val_start: usize,
    pub(crate) val_end: usize,
}

fn skip_pdf_comment(bytes: &[u8], mut i: usize) -> usize {
    i += 1;
    while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
        i += 1;
    }
    i
}

fn skip_ws_and_comments(bytes: &[u8], mut i: usize) -> usize {
    while i < bytes.len() {
        if bytes[i] == b'%' {
            i = skip_pdf_comment(bytes, i);
        } else if is_ws(bytes[i]) {
            i += 1;
        } else {
            break;
        }
    }
    i
}

fn skip_hex_string(bytes: &[u8], start: usize) -> usize {
    let mut i = start + 1;
    while i < bytes.len() && bytes[i] != b'>' {
        i += 1;
    }
    if i < bytes.len() { i + 1 } else { i }
}

fn skip_pdf_name(bytes: &[u8], start: usize) -> usize {
    let mut i = start + 1;
    while i < bytes.len() && !is_ws(bytes[i]) && !is_delim(bytes[i]) {
        i += 1;
    }
    i
}

fn skip_balanced_parens(bytes: &[u8], start: usize) -> usize {
    let mut i = start + 1;
    let mut depth = 1usize;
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

fn skip_balanced_dict_or_array(bytes: &[u8], start: usize) -> usize {
    let mut dict_depth = 0isize;
    let mut arr_depth = 0isize;
    let mut i = start;
    while i < bytes.len() {
        let b = bytes[i];
        i = match b {
            b'%' => skip_pdf_comment(bytes, i),
            b'(' => skip_balanced_parens(bytes, i),
            b'<' if bytes.get(i + 1) == Some(&b'<') => {
                dict_depth += 1;
                i + 2
            }
            b'>' if bytes.get(i + 1) == Some(&b'>') => {
                dict_depth -= 1;
                i + 2
            }
            b'<' => skip_hex_string(bytes, i),
            b'[' => {
                arr_depth += 1;
                i + 1
            }
            b']' => {
                arr_depth -= 1;
                i + 1
            }
            _ => i + 1,
        };
        if dict_depth == 0 && arr_depth == 0 {
            return i;
        }
    }
    i
}

pub(crate) fn skip_pdf_value_lenient(bytes: &[u8], start: usize) -> usize {
    let mut i = skip_ws_and_comments(bytes, start);
    let Some(&b) = bytes.get(i) else {
        return i;
    };
    if b == b'(' {
        return skip_balanced_parens(bytes, i);
    }
    if b == b'[' || (b == b'<' && bytes.get(i + 1) == Some(&b'<')) {
        return skip_balanced_dict_or_array(bytes, i);
    }
    if b == b'<' {
        return skip_hex_string(bytes, i);
    }
    if b.is_ascii_digit() {
        let mut p = i;
        while p < bytes.len() && bytes[p].is_ascii_digit() {
            p += 1;
        }
        let p2 = skip_ws_and_comments(bytes, p);
        let mut g = p2;
        while g < bytes.len() && bytes[g].is_ascii_digit() {
            g += 1;
        }
        if g > p2 {
            let p3 = skip_ws_and_comments(bytes, g);
            if bytes.get(p3) == Some(&b'R')
                && (p3 + 1 >= bytes.len() || is_ws(bytes[p3 + 1]) || is_delim(bytes[p3 + 1]))
            {
                return p3 + 1;
            }
        }
    }
    if b == b'/' {
        return skip_pdf_name(bytes, i);
    }
    while i < bytes.len() && !is_ws(bytes[i]) && !is_delim(bytes[i]) {
        i += 1;
    }
    i
}

fn advance_non_key_token(bytes: &[u8], pos: usize) -> usize {
    match bytes.get(pos) {
        Some(b'(') => skip_balanced_parens(bytes, pos),
        Some(b'<') if bytes.get(pos + 1) == Some(&b'<') => skip_balanced_dict_or_array(bytes, pos),
        Some(b'<') => skip_hex_string(bytes, pos),
        Some(b'[') => skip_balanced_dict_or_array(bytes, pos),
        _ => pos + 1,
    }
}

/// Scans top-level key/value spans of a PDF dictionary (or bare fragment), returning byte offsets
/// into the Latin-1 representation matching `scanPdfDictEntries`.
pub(crate) fn scan_dict_spans_bytes(bytes: &[u8]) -> Vec<DictSpan> {
    let mut entries = Vec::new();
    let mut i = skip_ws_and_comments(bytes, 0);
    let has_outer_dict = bytes.get(i..i + 2) == Some(b"<<");
    if has_outer_dict {
        i += 2;
    }
    while i < bytes.len() {
        i = skip_ws_and_comments(bytes, i);
        if i >= bytes.len() {
            break;
        }
        if has_outer_dict && bytes.get(i..i + 2) == Some(b">>") {
            break;
        }
        if bytes[i] != b'/' {
            i = advance_non_key_token(bytes, i);
            continue;
        }
        let key_start = i;
        let key_end = skip_pdf_name(bytes, key_start);
        let raw_key = latin1_to_string(&bytes[key_start..key_end]);
        let decoded_key = decode_name_raw(&raw_key);
        let val_start = skip_ws_and_comments(bytes, key_end);
        let val_end = skip_pdf_value_lenient(bytes, val_start);
        entries.push(DictSpan {
            decoded_key,
            key_start,
            val_start,
            val_end,
        });
        i = val_end.max(key_end);
    }
    entries
}

pub(crate) fn scan_dict_spans(dict_text: &str) -> Vec<DictSpan> {
    scan_dict_spans_bytes(&string_to_latin1(dict_text))
}

pub(crate) fn dict_value_slice(dict_text: &str, span: &DictSpan) -> String {
    let bytes = string_to_latin1(dict_text);
    latin1_to_string(&bytes[span.val_start..span.val_end])
}

pub(crate) fn get_dict_entry_value(dict_text: &str, key: &str) -> Option<String> {
    let bytes = string_to_latin1(dict_text);
    let target = decode_name_raw(key);
    scan_dict_spans_bytes(&bytes)
        .into_iter()
        .find(|e| e.decoded_key == target)
        .map(|e| {
            latin1_to_string(&bytes[e.val_start..e.val_end])
                .trim()
                .to_string()
        })
}

fn has_dict_key_recursive_bytes(bytes: &[u8], target: &str) -> bool {
    for entry in scan_dict_spans_bytes(bytes) {
        if entry.decoded_key == target {
            return true;
        }
        let val = &bytes[entry.val_start..entry.val_end];
        if val.starts_with(b"<<")
            && val.ends_with(b">>")
            && has_dict_key_recursive_bytes(val, target)
        {
            return true;
        }
    }
    false
}

pub(crate) fn has_dict_key_recursive(dict_text: &str, key: &str) -> bool {
    has_dict_key_recursive_bytes(&string_to_latin1(dict_text), &decode_name_raw(key))
}

fn strip_dict_key_recursive_bytes(bytes: &[u8], target: &str) -> (Vec<u8>, usize) {
    let entries = scan_dict_spans_bytes(bytes);
    if entries.is_empty() {
        return (bytes.to_vec(), 0);
    }
    let mut out = Vec::with_capacity(bytes.len());
    let mut cursor = 0usize;
    let mut removed = 0usize;
    for e in entries {
        if e.decoded_key == target {
            out.extend_from_slice(&bytes[cursor..e.key_start]);
            cursor = e.val_end;
            removed += 1;
            continue;
        }
        let val = &bytes[e.val_start..e.val_end];
        if val.starts_with(b"<<") && val.ends_with(b">>") {
            let (inner, inner_rem) = strip_dict_key_recursive_bytes(val, target);
            if inner_rem > 0 {
                out.extend_from_slice(&bytes[cursor..e.val_start]);
                out.extend_from_slice(&inner);
                cursor = e.val_end;
                removed += inner_rem;
            }
        }
    }
    if removed == 0 {
        return (bytes.to_vec(), 0);
    }
    out.extend_from_slice(&bytes[cursor..]);
    (out, removed)
}

pub(crate) fn strip_balanced_dict_entry(dict_text: &str, key: &str) -> (String, usize) {
    let (out, removed) =
        strip_dict_key_recursive_bytes(&string_to_latin1(dict_text), &decode_name_raw(key));
    (latin1_to_string(&out), removed)
}

pub(crate) fn replace_dict_key_value(
    dict_text: &str,
    key: &str,
    replacement: Option<&str>,
) -> String {
    let bytes = string_to_latin1(dict_text);
    let target = decode_name_raw(key);
    let Some(entry) = scan_dict_spans_bytes(&bytes)
        .into_iter()
        .find(|e| e.decoded_key == target)
    else {
        return dict_text.to_string();
    };
    if let Some(rep) = replacement {
        let mut out = Vec::with_capacity(bytes.len() + rep.len());
        out.extend_from_slice(&bytes[..entry.val_start]);
        out.extend_from_slice(&string_to_latin1(rep));
        out.extend_from_slice(&bytes[entry.val_end..]);
        latin1_to_string(&out)
    } else {
        strip_balanced_dict_entry(dict_text, key).0
    }
}

fn parse_bounded_uint(bytes: &[u8], start: usize, end: usize) -> Option<u32> {
    if end <= start || end - start > 10 {
        return None;
    }
    let mut val = 0u64;
    for &b in &bytes[start..end] {
        if !b.is_ascii_digit() {
            return None;
        }
        val = val * 10 + u64::from(b - b'0');
    }
    (val <= 2_147_483_647).then(|| u32::try_from(val).unwrap_or(0))
}

/// Scans indirect object references (`N G R`) in a PDF dictionary or array while ignoring
/// comments, literal strings, hex strings, and names (matching `scanPdfReferences`).
pub(crate) fn scan_pdf_references(text: &str) -> Vec<u32> {
    let bytes = string_to_latin1(text);
    let mut out = Vec::new();
    let mut first: Option<(u32, usize, usize)> = None;
    let mut last: Option<(u32, usize, usize)> = None;
    let mut i = skip_ws_and_comments(&bytes, 0);
    while i < bytes.len() {
        let b = bytes[i];
        if is_delim(b) {
            i = match b {
                b'(' => skip_balanced_parens(&bytes, i),
                b'/' => skip_pdf_name(&bytes, i),
                b'<' if bytes.get(i + 1) == Some(&b'<') => i + 2,
                b'<' => skip_hex_string(&bytes, i),
                _ => i + 1,
            };
        } else {
            let start = i;
            while i < bytes.len() && !is_ws(bytes[i]) && !is_delim(bytes[i]) {
                i += 1;
            }
            if b.is_ascii_digit() {
                first = last;
                last = parse_bounded_uint(&bytes, start, i).map(|v| (v, start, i));
                i = skip_ws_and_comments(&bytes, i);
                continue;
            }
            if b == b'R'
                && i == start + 1
                && let Some((obj_num, _, _)) = first
                && obj_num > 0
                && let Some((gen_num, gs, ge)) = last
                && ge - gs <= 5
                && gen_num <= 65_535
            {
                out.push(obj_num);
            }
        }
        first = None;
        last = None;
        i = skip_ws_and_comments(&bytes, i);
    }
    out
}

pub(crate) fn parse_single_ref(raw: &str) -> Option<u32> {
    let mut parts = raw.split_whitespace();
    let n = parts.next()?;
    let g = parts.next()?;
    let r = parts.next()?;
    if parts.next().is_some() || r != "R" || !g.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    n.parse().ok()
}

pub(crate) fn extract_ref_obj_num(dict_text: &str, key: &str) -> Option<u32> {
    let bytes = string_to_latin1(dict_text);
    let target = decode_name_raw(key);
    scan_dict_spans_bytes(&bytes)
        .into_iter()
        .find(|e| e.decoded_key == target)
        .and_then(|e| parse_single_ref(&latin1_to_string(&bytes[e.val_start..e.val_end])))
}
