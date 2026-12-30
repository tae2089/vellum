//! Strict PDF encryption detection, indirect object scanning, and fail-closed
//! `/ObjStm` + `/XRef` unpacking matching `pdf-redact-unpack.ts` (#3959).

use std::collections::BTreeMap;

use crate::pdf_type3_redact::pdf_parse::{
    find_dict_end, find_subslice, is_delim, is_ws, latin1_to_string, parse_ref_num,
    skip_pdf_literal, skip_ws_comments, split_object_stream,
};

use super::dict_scan::{get_dict_entry_value, scan_dict_spans};
use super::stream_filters::decode_pdf_stream;

const MAX_OBJSTM_INFLATE: usize = 32 * 1024 * 1024;
const TRAILER_SCAN_WINDOW: usize = 65_536;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum EncryptionState {
    Unencrypted,
    Encrypted,
    Unknown,
}

#[derive(Debug, Clone)]
pub(crate) struct PdfObjEntry {
    pub(crate) obj_num: u32,
    pub(crate) gen_num: u16,
    pub(crate) dict: String,
    pub(crate) stream: Option<Vec<u8>>,
}

#[derive(Debug, Clone)]
pub(crate) struct UnpackedPdf {
    pub(crate) entries: BTreeMap<u32, PdfObjEntry>,
    pub(crate) order: Vec<u32>,
    pub(crate) root_obj_num: u32,
    pub(crate) info_obj_num: u32,
    pub(crate) was_compressed: bool,
}

fn trim_bytes(mut b: &[u8]) -> &[u8] {
    while let Some(&first) = b.first() {
        if is_ws(first) {
            b = &b[1..];
        } else {
            break;
        }
    }
    while let Some(&last) = b.last() {
        if is_ws(last) {
            b = &b[..b.len() - 1];
        } else {
            break;
        }
    }
    b
}

fn find_endobj(bytes: &[u8], body_start: usize) -> Option<usize> {
    if let Some(dict_end) = find_dict_end(bytes, body_start, 0) {
        let kw = skip_ws_comments(bytes, dict_end);
        if bytes.get(kw..kw + 6) == Some(b"stream") {
            let mut data_start = kw + 6;
            if bytes.get(data_start) == Some(&b'\r') {
                data_start += 1;
            }
            if bytes.get(data_start) == Some(&b'\n') {
                data_start += 1;
            }
            let dict_str = latin1_to_string(&bytes[body_start..dict_end]);
            let search_from = get_dict_entry_value(&dict_str, "/Length")
                .and_then(|v| v.trim().parse::<usize>().ok())
                .and_then(|len| data_start.checked_add(len))
                .filter(|&end| end <= bytes.len())
                .unwrap_or(data_start);
            let s_end = find_subslice(bytes, b"endstream", search_from)
                .or_else(|| find_subslice(bytes, b"endstream", data_start))?;
            return find_subslice(bytes, b"endobj", s_end + 9);
        }
    }
    let mut p = body_start;
    while p < bytes.len() {
        if bytes[p] == b'(' {
            p = skip_pdf_literal(bytes, p)?;
            continue;
        }
        if bytes.get(p..p + 6) == Some(b"endobj")
            && (p == 0 || is_ws(bytes[p - 1]) || is_delim(bytes[p - 1]))
        {
            return Some(p);
        }
        p += 1;
    }
    None
}

pub(crate) fn parse_top_level_objects(bytes: &[u8]) -> Vec<PdfObjEntry> {
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < bytes.len() {
        let line_start = skip_ws_comments(bytes, i);
        if line_start >= bytes.len() {
            break;
        }
        let mut p = line_start;
        while p < bytes.len() && bytes[p].is_ascii_digit() {
            p += 1;
        }
        if p > line_start {
            let p2 = skip_ws_comments(bytes, p);
            let mut g = p2;
            while g < bytes.len() && bytes[g].is_ascii_digit() {
                g += 1;
            }
            if g > p2 {
                let p3 = skip_ws_comments(bytes, g);
                if bytes.get(p3..p3 + 3) == Some(b"obj")
                    && (p3 + 3 >= bytes.len() || is_ws(bytes[p3 + 3]) || is_delim(bytes[p3 + 3]))
                    && let Ok(num_str) = std::str::from_utf8(&bytes[line_start..p])
                    && let Ok(gen_str) = std::str::from_utf8(&bytes[p2..g])
                    && let Ok(obj_num) = num_str.parse::<u32>()
                    && let Ok(gen_num) = gen_str.parse::<u16>()
                {
                    let body_start = skip_ws_comments(bytes, p3 + 3);
                    if let Some(end_obj) = find_endobj(bytes, body_start) {
                        let body = trim_bytes(&bytes[body_start..end_obj]);
                        let entry = if let Some(sp) = split_object_stream(body) {
                            PdfObjEntry {
                                obj_num,
                                gen_num,
                                dict: latin1_to_string(&body[..sp.dict_end]),
                                stream: Some(body[sp.data_start..sp.data_end].to_vec()),
                            }
                        } else {
                            PdfObjEntry {
                                obj_num,
                                gen_num,
                                dict: latin1_to_string(body),
                                stream: None,
                            }
                        };
                        out.push(entry);
                        i = end_obj + 6;
                        continue;
                    }
                }
            }
        }
        i = line_start + 1;
    }
    out
}

fn parse_trailer_dict_at(slice: &[u8], pos: usize) -> Option<(u32, u32, bool, usize)> {
    let d_start = skip_ws_comments(slice, pos + 7);
    let d_end = find_dict_end(slice, d_start, 0)?;
    let dict = latin1_to_string(&slice[d_start..d_end]);
    let r = get_dict_entry_value(&dict, "/Root")
        .and_then(|v| parse_ref_num(&v))
        .unwrap_or(0);
    let inf = get_dict_entry_value(&dict, "/Info")
        .and_then(|v| parse_ref_num(&v))
        .unwrap_or(0);
    Some((
        r,
        inf,
        get_dict_entry_value(&dict, "/Encrypt").is_some(),
        d_end,
    ))
}

fn find_last_startxref(pdf_bytes: &[u8]) -> Option<usize> {
    let tail = &pdf_bytes[pdf_bytes.len().saturating_sub(2048)..];
    let (mut found, mut from) = (None, 0usize);
    while let Some(pos) = find_subslice(tail, b"startxref", from) {
        let s = skip_ws_comments(tail, pos + 9);
        let p = s + tail[s..].iter().take_while(|b| b.is_ascii_digit()).count();
        if let Some(off) = std::str::from_utf8(&tail[s..p])
            .ok()
            .and_then(|v| v.parse::<usize>().ok())
            && off < pdf_bytes.len()
        {
            found = Some(off);
        }
        from = pos + 9;
    }
    found
}

pub(crate) fn read_trailer_refs_from_bytes(pdf_bytes: &[u8]) -> (u32, u32, bool) {
    if let Some(off) = find_last_startxref(pdf_bytes)
        && let Some(pos) = find_subslice(&pdf_bytes[off..], b"trailer", 0)
        && let Some((r, inf, enc, _)) = parse_trailer_dict_at(&pdf_bytes[off..], pos)
        && r > 0
    {
        return (r, inf, enc);
    }
    let tail = &pdf_bytes[pdf_bytes.len().saturating_sub(TRAILER_SCAN_WINDOW)..];
    let (mut root, mut info, mut encrypt, mut search) = (0u32, 0u32, false, 0usize);
    while let Some(pos) = find_subslice(tail, b"trailer", search) {
        let Some((r, inf, enc, d_end)) = parse_trailer_dict_at(tail, pos) else {
            break;
        };
        encrypt |= enc;
        if r > 0 {
            root = r;
        }
        if inf > 0 {
            info = inf;
        }
        search = d_end;
    }
    (root, info, encrypt)
}

pub(crate) fn detect_encryption_state(
    pdf_bytes: &[u8],
    top_level: &[PdfObjEntry],
) -> EncryptionState {
    let head = &pdf_bytes[..pdf_bytes.len().min(1024)];
    if find_subslice(head, b"%PDF-", 0).is_none() {
        return EncryptionState::Unknown;
    }
    let (mut root, _, mut encrypt) = read_trailer_refs_from_bytes(pdf_bytes);
    let mut saw_xref_stream = false;
    for obj in top_level {
        if get_dict_entry_value(&obj.dict, "/Type").as_deref() == Some("/XRef") {
            saw_xref_stream = true;
            if get_dict_entry_value(&obj.dict, "/Encrypt").is_some() {
                encrypt = true;
            }
            if root == 0
                && let Some(r) =
                    get_dict_entry_value(&obj.dict, "/Root").and_then(|v| parse_ref_num(&v))
            {
                root = r;
            }
        }
    }
    if encrypt {
        return EncryptionState::Encrypted;
    }
    if root > 0 || saw_xref_stream || !top_level.is_empty() {
        EncryptionState::Unencrypted
    } else {
        EncryptionState::Unknown
    }
}

fn decode_objstm_strict(
    entry: &PdfObjEntry,
    label: &str,
) -> Result<Vec<(u32, PdfObjEntry)>, String> {
    let fail = || format!("Cannot verify {label} in compressed /ObjStm PDF.");
    let raw = entry.stream.as_deref().ok_or_else(fail)?;
    let count = get_dict_entry_value(&entry.dict, "/N")
        .and_then(|v| v.parse::<usize>().ok())
        .ok_or_else(fail)?;
    let first = get_dict_entry_value(&entry.dict, "/First")
        .and_then(|v| v.parse::<usize>().ok())
        .ok_or_else(fail)?;
    let inflated =
        decode_pdf_stream(&entry.dict, raw, None, MAX_OBJSTM_INFLATE).ok_or_else(fail)?;
    if first > inflated.len() {
        return Err(fail());
    }
    let nums: Vec<usize> = latin1_to_string(&inflated[..first])
        .split_whitespace()
        .map(str::parse::<usize>)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| fail())?;
    if nums.len() < count.saturating_mul(2) {
        return Err(fail());
    }
    let data = &inflated[first..];
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let obj_num = u32::try_from(nums[i * 2]).map_err(|_| fail())?;
        let start = nums[i * 2 + 1];
        let end = if i + 1 < count {
            nums[(i + 1) * 2 + 1]
        } else {
            data.len()
        };
        if obj_num == 0 || start > end || end > data.len() {
            return Err(fail());
        }
        let body = trim_bytes(&data[start..end]);
        let entry = if let Some(sp) = split_object_stream(body) {
            PdfObjEntry {
                obj_num,
                gen_num: 0,
                dict: latin1_to_string(&body[..sp.dict_end]),
                stream: Some(body[sp.data_start..sp.data_end].to_vec()),
            }
        } else {
            PdfObjEntry {
                obj_num,
                gen_num: 0,
                dict: latin1_to_string(body),
                stream: None,
            }
        };
        out.push((obj_num, entry));
    }
    Ok(out)
}

fn is_container_type(dict: &str) -> bool {
    scan_dict_spans(dict).into_iter().any(|e| {
        if e.decoded_key != "/Type" {
            return false;
        }
        let v = get_dict_entry_value(dict, "/Type").unwrap_or_default();
        v == "/ObjStm" || v == "/XRef"
    })
}

/// Unpacks classic or PDF 1.5+ compressed `/ObjStm` + `/XRef` streams strictly (#3959).
pub(crate) fn unpack_pdf_for_redaction_scrub(
    pdf_bytes: &[u8],
    top_level: Vec<PdfObjEntry>,
    label: &str,
    require_root: bool,
) -> Result<UnpackedPdf, String> {
    let fail = || format!("Cannot verify {label} in compressed /ObjStm PDF.");
    let (mut root, mut info, _) = read_trailer_refs_from_bytes(pdf_bytes);
    let mut was_compressed = false;
    let mut entries = BTreeMap::new();
    let mut order = Vec::new();
    let mut objstm_entries = Vec::new();
    let mut top_seq: BTreeMap<u32, usize> = BTreeMap::new();
    let mut xref_ids = Vec::new();

    for (seq, obj) in top_level.into_iter().enumerate() {
        if obj.stream.is_none() && is_container_type(&obj.dict) {
            return Err(fail());
        }
        match get_dict_entry_value(&obj.dict, "/Type").as_deref() {
            Some("/XRef") => {
                was_compressed = true;
                if let Some(r) =
                    get_dict_entry_value(&obj.dict, "/Root").and_then(|v| parse_ref_num(&v))
                {
                    root = r;
                }
                if let Some(inf) =
                    get_dict_entry_value(&obj.dict, "/Info").and_then(|v| parse_ref_num(&v))
                {
                    info = inf;
                }
                xref_ids.push(obj.obj_num);
            }
            Some("/ObjStm") => {
                was_compressed = true;
                objstm_entries.push((seq, obj));
            }
            _ => {
                if !top_seq.contains_key(&obj.obj_num) {
                    order.push(obj.obj_num);
                }
                top_seq.insert(obj.obj_num, seq);
                entries.insert(obj.obj_num, obj);
            }
        }
    }
    if was_compressed {
        for (stm_seq, stm) in &objstm_entries {
            for (inner_id, inner_entry) in decode_objstm_strict(stm, label)? {
                let is_newer = top_seq
                    .get(&inner_id)
                    .is_none_or(|&prev_seq| *stm_seq > prev_seq);
                if is_newer {
                    if !top_seq.contains_key(&inner_id) && !entries.contains_key(&inner_id) {
                        order.push(inner_id);
                    }
                    top_seq.insert(inner_id, *stm_seq);
                    entries.insert(inner_id, inner_entry);
                }
            }
        }
    }
    let _ = xref_ids;
    if require_root && root == 0 {
        return Err(format!(
            "Cannot verify {label}: PDF trailer is missing /Root."
        ));
    }
    Ok(UnpackedPdf {
        entries,
        order,
        root_obj_num: root,
        info_obj_num: info,
        was_compressed,
    })
}
