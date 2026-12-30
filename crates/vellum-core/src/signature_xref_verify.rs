use std::collections::HashMap;

use super::increment_parse::{
    DictEntries, ParsedIncrement, get_entry, has_entry, parse_top_level_dict_entries, skip_ws,
};
use super::{find_subslice, is_ws, parse_uint};
use crate::zlib_inflate::{unfilter_png_predictor, zlib_inflate};

#[path = "signature_xref_classic.rs"]
mod xref_classic;
use xref_classic::{ClassicXrefParse, has_tampered_trailer_root, parse_classic_xref_entries};

const MAX_XREF_INFLATE_BYTES: usize = 4 * 1024 * 1024;
const MAX_XREF_ENTRIES: usize = 4_096;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum XrefVerifyStatus {
    Valid,
    Tampered,
    Unverifiable,
}

fn parse_int_array(raw: &[u8]) -> Option<Vec<u32>> {
    let inner = raw.strip_prefix(b"[")?.strip_suffix(b"]")?;
    let mut out = Vec::new();
    let mut i = skip_ws(inner, 0);
    while i < inner.len() {
        let (v, next) = parse_uint(inner, i)?;
        out.push(v);
        i = skip_ws(inner, next);
    }
    Some(out)
}

fn extract_stream_bytes(body: &[u8], stream_start: usize) -> &[u8] {
    let mut data = &body[stream_start..];
    if let Some(end) = find_subslice(data, b"endstream", 0) {
        data = &data[..end];
    }
    if let Some(stripped) = data.strip_suffix(b"\r\n") {
        data = stripped;
    } else if let Some(stripped) = data.strip_suffix(b"\n") {
        data = stripped;
    } else if let Some(stripped) = data.strip_suffix(b"\r") {
        data = stripped;
    }
    data
}

fn read_be_uint(slice: &[u8]) -> usize {
    let mut v = 0usize;
    for &b in slice {
        v = (v << 8) | usize::from(b);
    }
    v
}

fn extract_predictor_columns(entries: &DictEntries<'_>, row_width: usize) -> Option<(u32, usize)> {
    let Some(parms) = get_entry(entries, b"/DecodeParms") else {
        return Some((1, row_width));
    };
    let (p_entries, _) = parse_top_level_dict_entries(parms)?;
    let predictor = get_entry(&p_entries, b"/Predictor")
        .and_then(|v| parse_uint(v.trim_ascii(), 0).map(|(n, _)| n))
        .unwrap_or(1);
    let cols = get_entry(&p_entries, b"/Columns")
        .and_then(|v| parse_uint(v.trim_ascii(), 0).map(|(n, _)| n as usize))
        .unwrap_or(row_width);
    Some((predictor, cols))
}

fn verify_root_match(entries: &DictEntries<'_>, prev_root: Option<&[u8]>) -> bool {
    if let (Some(cur), Some(prev)) = (get_entry(entries, b"/Root"), prev_root) {
        let mut norm_cur = cur.to_vec();
        norm_cur.retain(|b| !is_ws(*b));
        let mut norm_prev = prev.to_vec();
        norm_prev.retain(|b| !is_ws(*b));
        return norm_cur == norm_prev;
    }
    true
}

fn verify_xref_stream_entries(
    decoded: &[u8],
    entries: &DictEntries<'_>,
    allowed_offsets: &HashMap<u32, usize>,
    objstm_counts: &HashMap<u32, usize>,
    prev_len: usize,
) -> XrefVerifyStatus {
    let Some(w) = get_entry(entries, b"/W")
        .and_then(parse_int_array)
        .filter(|v| v.len() == 3)
    else {
        return XrefVerifyStatus::Unverifiable;
    };
    let (w1, w2, w3) = (w[0] as usize, w[1] as usize, w[2] as usize);
    let row_len = w1 + w2 + w3;
    if row_len == 0 {
        return XrefVerifyStatus::Unverifiable;
    }
    let size = get_entry(entries, b"/Size")
        .and_then(|v| parse_uint(v.trim_ascii(), 0).map(|(n, _)| n))
        .unwrap_or(0);
    let index = get_entry(entries, b"/Index")
        .and_then(parse_int_array)
        .unwrap_or_else(|| vec![0, size]);
    if !index.len().is_multiple_of(2) {
        return XrefVerifyStatus::Unverifiable;
    }
    let (mut cursor, mut checked_rows) = (0usize, 0usize);
    for &[start_id, count] in index.as_chunks::<2>().0 {
        if checked_rows.saturating_add(count as usize) > MAX_XREF_ENTRIES {
            return XrefVerifyStatus::Unverifiable;
        }
        checked_rows += count as usize;
        for i in 0..count {
            let Some(row) = decoded.get(cursor..cursor + row_len) else {
                return XrefVerifyStatus::Unverifiable;
            };
            cursor += row_len;
            let Some(obj_num) = start_id.checked_add(i) else {
                return XrefVerifyStatus::Tampered;
            };
            if obj_num == 0 {
                continue;
            }
            let entry_type = if w1 == 0 { 1 } else { read_be_uint(&row[..w1]) };
            let (f2, f3) = (
                read_be_uint(&row[w1..w1 + w2]),
                read_be_uint(&row[w1 + w2..]),
            );
            match entry_type {
                0 => return XrefVerifyStatus::Tampered,
                1 if f2 < prev_len || allowed_offsets.get(&obj_num) != Some(&f2) => {
                    return XrefVerifyStatus::Tampered;
                }
                1 => {}
                2 => {
                    let Ok(stm_id) = u32::try_from(f2) else {
                        return XrefVerifyStatus::Tampered;
                    };
                    if stm_id == 0 || allowed_offsets.contains_key(&obj_num) {
                        return XrefVerifyStatus::Tampered;
                    }
                    let Some(&stm_n) = objstm_counts.get(&stm_id) else {
                        return XrefVerifyStatus::Unverifiable;
                    };
                    if f3 >= stm_n {
                        return XrefVerifyStatus::Tampered;
                    }
                }
                _ => return XrefVerifyStatus::Unverifiable,
            }
        }
    }
    XrefVerifyStatus::Valid
}

fn verify_single_xref_stream(
    body: &[u8],
    entries: &DictEntries<'_>,
    stream_start: Option<usize>,
    prev_root: Option<&[u8]>,
    allowed_offsets: &HashMap<u32, usize>,
    objstm_counts: &HashMap<u32, usize>,
    prev_len: usize,
) -> XrefVerifyStatus {
    let Some(start) = stream_start else {
        return XrefVerifyStatus::Unverifiable;
    };
    if !verify_root_match(entries, prev_root) {
        return XrefVerifyStatus::Tampered;
    }
    let raw = extract_stream_bytes(body, start);
    let is_flate = match get_entry(entries, b"/Filter") {
        None => false,
        Some(f) => {
            let norm: Vec<u8> = f.iter().copied().filter(|b| !is_ws(*b)).collect();
            match norm.as_slice() {
                b"/FlateDecode" | b"[/FlateDecode]" | b"/Fl" | b"[/Fl]" => true,
                _ => return XrefVerifyStatus::Unverifiable,
            }
        }
    };
    let mut decoded = if is_flate {
        match zlib_inflate(raw, MAX_XREF_INFLATE_BYTES) {
            Ok(v) => v,
            Err(_) => return XrefVerifyStatus::Unverifiable,
        }
    } else {
        raw.to_vec()
    };
    let w_sum = get_entry(entries, b"/W")
        .and_then(parse_int_array)
        .filter(|w| w.len() == 3)
        .map_or(0, |w| (w[0] + w[1] + w[2]) as usize);
    if w_sum > 0 && has_entry(entries, b"/DecodeParms") {
        let Some((predictor, cols)) = extract_predictor_columns(entries, w_sum) else {
            return XrefVerifyStatus::Unverifiable;
        };
        if (10..=15).contains(&predictor) {
            let Ok(u) = unfilter_png_predictor(&decoded, cols) else {
                return XrefVerifyStatus::Unverifiable;
            };
            decoded = u;
        } else if predictor != 1 {
            return XrefVerifyStatus::Unverifiable;
        }
    }
    verify_xref_stream_entries(&decoded, entries, allowed_offsets, objstm_counts, prev_len)
}

/// Validates incremental xref tables, trailer `/Root`, and `/XRef` streams (including
/// `/FlateDecode` + PNG predictor streams) while keeping unverified streams distinct (#859, #956).
/// Reuses the cached `prev_root` from `PrevObjectIndex` to avoid re-scanning `prev_pdf` (#1278).
pub(super) fn verify_increment_xref_integrity(
    prev_len: usize,
    prev_root: Option<&[u8]>,
    gap: &[u8],
    parsed: &ParsedIncrement<'_>,
) -> XrefVerifyStatus {
    if has_tampered_trailer_root(prev_root, gap) {
        return XrefVerifyStatus::Tampered;
    }
    let xref_entries = match parse_classic_xref_entries(gap) {
        ClassicXrefParse::Entries(entries) => entries,
        ClassicXrefParse::LimitExceeded => return XrefVerifyStatus::Unverifiable,
        ClassicXrefParse::Malformed => return XrefVerifyStatus::Tampered,
    };
    let allowed_offsets: HashMap<u32, usize> = parsed
        .objects
        .iter()
        .map(|&(id, rel_off, _)| (id, prev_len + rel_off))
        .collect();

    for entry in xref_entries {
        if entry.obj_num == 0 {
            continue;
        }
        if !entry.in_use
            || entry.offset < prev_len
            || allowed_offsets.get(&entry.obj_num) != Some(&entry.offset)
        {
            return XrefVerifyStatus::Tampered;
        }
    }

    let mut objstm_counts = HashMap::new();
    for &(id, _, body) in &parsed.objects {
        if let Some((entries, Some(_))) = parse_top_level_dict_entries(body)
            && get_entry(&entries, b"/Type") == Some(b"/ObjStm")
            && let Some((n, _)) =
                get_entry(&entries, b"/N").and_then(|v| parse_uint(v.trim_ascii(), 0))
        {
            objstm_counts.insert(id, n as usize);
        }
    }

    for &(_, _, body) in &parsed.objects {
        if let Some((entries, stream_start)) = parse_top_level_dict_entries(body)
            && get_entry(&entries, b"/Type") == Some(b"/XRef")
        {
            let status = verify_single_xref_stream(
                body,
                &entries,
                stream_start,
                prev_root,
                &allowed_offsets,
                &objstm_counts,
                prev_len,
            );
            if status != XrefVerifyStatus::Valid {
                return status;
            }
        }
    }
    XrefVerifyStatus::Valid
}

#[cfg(test)]
#[path = "signature_xref_verify_tests.rs"]
mod tests;
