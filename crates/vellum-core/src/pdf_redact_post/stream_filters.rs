//! Multi-filter PDF stream decoder (`/FlateDecode`, `/ASCIIHexDecode`, `/ASCII85Decode`,
//! `/LZWDecode` with default `/EarlyChange 1`, and PNG predictors `10..=15`) (#4039). Zero `unsafe`.

use std::collections::BTreeMap;

use crate::pdf_type3_redact::pdf_parse::{decode_name_raw, is_delim, is_ws, latin1_to_string};
use crate::tiff_lzw::decode_pdf_lzw;
use crate::zlib_inflate::{unfilter_png_predictor_bpp, zlib_inflate};

use super::dict_scan::{get_dict_entry_value, parse_single_ref};
use super::unpack::PdfObjEntry;

fn resolve_str<'a, F>(raw: &str, resolve: &F) -> Option<String>
where
    F: Fn(u32) -> Option<&'a str>,
{
    let t = raw.trim();
    if let Some(id) = parse_single_ref(t) {
        resolve(id).map(str::to_string)
    } else {
        Some(t.to_string())
    }
}

fn parse_filter_names(raw: &str) -> Option<Vec<String>> {
    let t = raw.trim();
    if t.starts_with('/') {
        let b = t.as_bytes();
        let mut i = 1usize;
        while i < b.len() && !is_ws(b[i]) && !is_delim(b[i]) {
            i += 1;
        }
        return (i > 1).then(|| vec![decode_name_raw(&t[..i])]);
    }
    if !t.starts_with('[') || !t.ends_with(']') {
        return None;
    }
    let inner = &t.as_bytes()[1..t.len() - 1];
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < inner.len() {
        if is_ws(inner[i]) {
            i += 1;
            continue;
        }
        if inner[i] != b'/' {
            return None;
        }
        let start = i;
        i += 1;
        while i < inner.len() && !is_ws(inner[i]) && !is_delim(inner[i]) {
            i += 1;
        }
        if i == start + 1 {
            return None;
        }
        out.push(decode_name_raw(&latin1_to_string(&inner[start..i])));
    }
    (!out.is_empty()).then_some(out)
}

fn split_array_elements(raw: &str) -> Vec<String> {
    let t = raw.trim();
    if !t.starts_with('[') || !t.ends_with(']') {
        return Vec::new();
    }
    let s = &t[1..t.len() - 1];
    let bytes = s.as_bytes();
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < bytes.len() {
        while i < bytes.len() && is_ws(bytes[i]) {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        if s[i..].starts_with("<<") {
            let start = i;
            let mut depth = 0usize;
            while i < bytes.len() {
                if bytes[i] == b'<' && bytes.get(i + 1) == Some(&b'<') {
                    depth += 1;
                    i += 2;
                } else if bytes[i] == b'>' && bytes.get(i + 1) == Some(&b'>') {
                    depth = depth.saturating_sub(1);
                    i += 2;
                    if depth == 0 {
                        break;
                    }
                } else {
                    i += 1;
                }
            }
            out.push(s[start..i].trim().to_string());
        } else {
            let start = i;
            while i < bytes.len()
                && !bytes[i..].starts_with(b"<<")
                && !bytes[i..].starts_with(b"null")
                && !is_delim(bytes[i])
            {
                if bytes[i] == b'R' && bytes.get(i + 1).is_none_or(|&b| is_ws(b) || is_delim(b)) {
                    i += 1;
                    break;
                }
                i += 1;
            }
            if i == start && bytes[i..].starts_with(b"null") {
                i += 4;
            } else if i == start {
                i += 1;
            }
            let tok = s[start..i].trim();
            if !tok.is_empty() {
                out.push(tok.to_string());
            }
        }
    }
    out
}

fn parse_i32_key(dict: &str, key: &str) -> Option<i32> {
    get_dict_entry_value(dict, key)?.trim().parse::<i32>().ok()
}

fn decode_run_length(data: &[u8], max_bytes: usize) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < data.len() {
        let len = data[i];
        i += 1;
        if len == 128 {
            break;
        }
        if len < 128 {
            let count = usize::from(len) + 1;
            if i + count > data.len() || out.len() + count > max_bytes {
                return None;
            }
            out.extend_from_slice(&data[i..i + count]);
            i += count;
        } else {
            let count = 257 - usize::from(len);
            let &val = data.get(i)?;
            i += 1;
            if out.len() + count > max_bytes {
                return None;
            }
            out.resize(out.len() + count, val);
        }
    }
    Some(out)
}

fn apply_tiff_predictor_2(data: &[u8], cols: usize, colors: usize, bpc: usize) -> Option<Vec<u8>> {
    if bpc != 8 || cols == 0 || colors == 0 {
        return None;
    }
    let row_bytes = cols.checked_mul(colors)?;
    if row_bytes == 0 || !data.len().is_multiple_of(row_bytes) {
        return None;
    }
    let mut out = data.to_vec();
    for row in out.chunks_mut(row_bytes) {
        for i in colors..row.len() {
            row[i] = row[i].wrapping_add(row[i - colors]);
        }
    }
    Some(out)
}

fn apply_predictor(data: Vec<u8>, parm: Option<&str>) -> Option<Vec<u8>> {
    let Some(p) = parm else {
        return Some(data);
    };
    let Some(predictor) = parse_i32_key(p, "/Predictor") else {
        return Some(data);
    };
    if predictor == 1 {
        return Some(data);
    }
    let cols = usize::try_from(parse_i32_key(p, "/Columns").unwrap_or(1))
        .ok()
        .filter(|&c| c > 0)?;
    let colors = usize::try_from(parse_i32_key(p, "/Colors").unwrap_or(1))
        .ok()
        .filter(|&c| c > 0)?;
    let bpc = usize::try_from(parse_i32_key(p, "/BitsPerComponent").unwrap_or(8))
        .ok()
        .filter(|&c| c > 0)?;
    if predictor == 2 {
        return apply_tiff_predictor_2(&data, cols, colors, bpc);
    }
    if (10..=15).contains(&predictor) {
        let bits = cols.checked_mul(colors)?.checked_mul(bpc)?;
        let row_bytes = bits.div_ceil(8);
        let bpp = colors.checked_mul(bpc)?.div_ceil(8).max(1);
        return unfilter_png_predictor_bpp(&data, row_bytes, bpp).ok();
    }
    None
}

fn decode_ascii_hex(data: &[u8]) -> Option<Vec<u8>> {
    let mut nibbles = Vec::new();
    for &b in data {
        if b == b'>' {
            break;
        }
        if is_ws(b) {
            continue;
        }
        let v = match b {
            b'0'..=b'9' => b - b'0',
            b'a'..=b'f' => b - b'a' + 10,
            b'A'..=b'F' => b - b'A' + 10,
            _ => return None,
        };
        nibbles.push(v);
    }
    if !nibbles.len().is_multiple_of(2) {
        nibbles.push(0);
    }
    Some(nibbles.chunks(2).map(|c| (c[0] << 4) | c[1]).collect())
}

fn flush_ascii85(group: &[u8], emit: usize, out: &mut Vec<u8>) -> Option<()> {
    let mut val = 0u64;
    for &d in group {
        val = val * 85 + u64::from(d);
    }
    let word = u32::try_from(val).ok()?;
    out.extend_from_slice(&word.to_be_bytes()[..emit]);
    Some(())
}

fn decode_ascii85(data: &[u8]) -> Option<Vec<u8>> {
    let (mut out, mut group) = (Vec::new(), Vec::with_capacity(5));
    let mut i = 0usize;
    while i < data.len() {
        let b = data[i];
        if b == b'~' && data.get(i + 1) == Some(&b'>') {
            break;
        }
        i += 1;
        if b <= 0x20 {
            continue;
        }
        if b == b'z' {
            if !group.is_empty() {
                return None;
            }
            out.extend_from_slice(&[0, 0, 0, 0]);
            continue;
        }
        if !(33..=117).contains(&b) {
            return None;
        }
        group.push(b - 33);
        if group.len() == 5 {
            flush_ascii85(&group, 4, &mut out)?;
            group.clear();
        }
    }
    if group.len() == 1 {
        return None;
    }
    if group.len() > 1 {
        let emit = group.len() - 1;
        while group.len() < 5 {
            group.push(84);
        }
        flush_ascii85(&group, emit, &mut out)?;
    }
    Some(out)
}

fn apply_single_filter(
    filter: &str,
    data: &[u8],
    parm: Option<&str>,
    max: usize,
) -> Option<Vec<u8>> {
    match filter {
        "/FlateDecode" | "/Fl" => apply_predictor(zlib_inflate(data, max).ok()?, parm),
        "/LZWDecode" | "/LZW" => {
            let early_change = parm.and_then(|p| parse_i32_key(p, "/EarlyChange")) != Some(0);
            apply_predictor(decode_pdf_lzw(data, max, early_change).ok()?, parm)
        }
        "/ASCIIHexDecode" | "/AHx" => decode_ascii_hex(data),
        "/ASCII85Decode" | "/A85" => decode_ascii85(data),
        "/RunLengthDecode" | "/RL" => decode_run_length(data, max),
        _ => None,
    }
}

fn decode_stream_inner<'a, F>(
    dict: &str,
    raw: &[u8],
    resolve: F,
    max_bytes: usize,
) -> Option<Vec<u8>>
where
    F: Fn(u32) -> Option<&'a str>,
{
    let Some(filter_raw) = get_dict_entry_value(dict, "/Filter") else {
        return Some(raw.to_vec());
    };
    let filter_str = resolve_str(&filter_raw, &resolve)?;
    let filters = parse_filter_names(&filter_str)?;
    let parms_raw = get_dict_entry_value(dict, "/DecodeParms");
    let parms_resolved = parms_raw.as_deref().and_then(|p| resolve_str(p, &resolve));
    let parms_arr = parms_resolved
        .as_deref()
        .filter(|p| p.trim_start().starts_with('['))
        .map(split_array_elements);
    let mut cur = raw.to_vec();
    for (idx, filter) in filters.iter().enumerate() {
        let step_tok = if let Some(arr) = &parms_arr {
            arr.get(idx).map(String::as_str)
        } else if filters.len() == 1 {
            parms_resolved.as_deref()
        } else {
            None
        };
        let step_parm = match step_tok.map(str::trim) {
            None | Some("null" | "") => None,
            Some(tok) => resolve_str(tok, &resolve),
        };
        cur = apply_single_filter(filter, &cur, step_parm.as_deref(), max_bytes)?;
    }
    Some(cur)
}

pub(crate) fn decode_pdf_stream(
    dict: &str,
    raw: &[u8],
    entries: Option<&BTreeMap<u32, PdfObjEntry>>,
    max_bytes: usize,
) -> Option<Vec<u8>> {
    decode_stream_inner(
        dict,
        raw,
        |id| entries.and_then(|m| m.get(&id)).map(|e| e.dict.as_str()),
        max_bytes,
    )
}

pub(crate) fn decode_pdf_stream_with_dicts(
    dict: &str,
    raw: &[u8],
    dicts: Option<&BTreeMap<u32, String>>,
    max_bytes: usize,
) -> Option<Vec<u8>> {
    decode_stream_inner(
        dict,
        raw,
        |id| dicts.and_then(|m| m.get(&id)).map(String::as_str),
        max_bytes,
    )
}
