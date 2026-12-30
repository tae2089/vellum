//! Indirect `/Length` lookup and `/Prev`-chained trailer resolution for `unpack.rs`.

use crate::pdf_type3_redact::pdf_parse::{
    find_dict_end, find_subslice, is_delim, is_ws, latin1_to_string, parse_ref_num,
    skip_pdf_literal, skip_ws_comments,
};

use super::dict_scan::get_dict_entry_value;

const TRAILER_SCAN_WINDOW: usize = 65_536;

fn resolve_indirect_int(bytes: &[u8], target_obj: u32) -> Option<usize> {
    let needle = format!("{target_obj} ");
    let mut from = 0usize;
    while let Some(pos) = find_subslice(bytes, needle.as_bytes(), from) {
        if pos > 0 && !is_ws(bytes[pos - 1]) && !is_delim(bytes[pos - 1]) {
            from = pos + needle.len();
            continue;
        }
        let p2 = skip_ws_comments(bytes, pos + needle.len());
        let mut g = p2;
        while g < bytes.len() && bytes[g].is_ascii_digit() {
            g += 1;
        }
        let p3 = skip_ws_comments(bytes, g);
        if g > p2 && bytes.get(p3..p3 + 3) == Some(b"obj") {
            let body = skip_ws_comments(bytes, p3 + 3);
            let end = body
                + bytes[body..]
                    .iter()
                    .take_while(|b| b.is_ascii_digit())
                    .count();
            if end > body
                && let Ok(v) = std::str::from_utf8(&bytes[body..end])
                    .unwrap_or("")
                    .parse::<usize>()
            {
                return Some(v);
            }
        }
        from = pos + needle.len();
    }
    None
}

pub(crate) fn find_endobj(bytes: &[u8], body_start: usize) -> Option<usize> {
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
                .and_then(|v| {
                    v.trim().parse::<usize>().ok().or_else(|| {
                        parse_ref_num(&v).and_then(|id| resolve_indirect_int(bytes, id))
                    })
                })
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

fn parse_trailer_dict_at(
    slice: &[u8],
    pos: usize,
) -> Option<(u32, u32, bool, Option<usize>, usize)> {
    let d_start = skip_ws_comments(slice, pos + 7);
    let d_end = find_dict_end(slice, d_start, 0)?;
    let dict = latin1_to_string(&slice[d_start..d_end]);
    let r = get_dict_entry_value(&dict, "/Root")
        .and_then(|v| parse_ref_num(&v))
        .unwrap_or(0);
    let inf = get_dict_entry_value(&dict, "/Info")
        .and_then(|v| parse_ref_num(&v))
        .unwrap_or(0);
    let prev = get_dict_entry_value(&dict, "/Prev").and_then(|v| v.trim().parse::<usize>().ok());
    Some((
        r,
        inf,
        get_dict_entry_value(&dict, "/Encrypt").is_some(),
        prev,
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
    if let Some(mut off) = find_last_startxref(pdf_bytes) {
        let (mut root, mut info, mut encrypt) = (0u32, 0u32, false);
        let mut hops = 0usize;
        while off < pdf_bytes.len() && hops < 32 {
            hops += 1;
            let Some(pos) = find_subslice(&pdf_bytes[off..], b"trailer", 0) else {
                break;
            };
            let Some((r, inf, enc, prev, _)) = parse_trailer_dict_at(&pdf_bytes[off..], pos) else {
                break;
            };
            encrypt |= enc;
            if root == 0 && r > 0 {
                root = r;
            }
            if info == 0 && inf > 0 {
                info = inf;
            }
            let Some(next_off) = prev.filter(|&p| p < off) else {
                break;
            };
            off = next_off;
        }
        if root > 0 {
            return (root, info, encrypt);
        }
    }
    let tail = &pdf_bytes[pdf_bytes.len().saturating_sub(TRAILER_SCAN_WINDOW)..];
    let (mut root, mut info, mut encrypt, mut search) = (0u32, 0u32, false, 0usize);
    while let Some(pos) = find_subslice(tail, b"trailer", search) {
        let Some((r, inf, enc, _, d_end)) = parse_trailer_dict_at(tail, pos) else {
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
