use std::collections::HashSet;

use super::{find_subslice, is_boundary, is_ws, parse_uint};

fn skip_ws(bytes: &[u8], mut i: usize) -> usize {
    while i < bytes.len() && is_ws(bytes[i]) {
        i += 1;
    }
    i
}

fn skip_xref_trailer_section(gap: &[u8], mut i: usize) -> Option<usize> {
    if gap[i..].starts_with(b"xref") {
        let next_trailer = find_subslice(gap, b"trailer", i + 4);
        let next_startxref = find_subslice(gap, b"startxref", i + 4);
        i = match (next_trailer, next_startxref) {
            (Some(t), Some(s)) => t.min(s),
            (Some(t), None) => t,
            (None, Some(s)) => s,
            (None, None) => return None,
        };
    }
    if gap[i..].starts_with(b"trailer") {
        let dict_start = find_subslice(gap, b"<<", i + 7)?;
        let dict_end = find_subslice(gap, b">>", dict_start + 2)?;
        i = skip_ws(gap, dict_end + 2);
    }
    if gap[i..].starts_with(b"startxref") {
        let eof = find_subslice(gap, b"%%EOF", i + 9)?;
        return Some(eof + 5);
    }
    None
}

/// Parses ALL incremental object updates across one or more `xref/trailer/startxref/%%EOF` sections (#467).
pub(super) fn parse_increment_objects(gap: &[u8]) -> Option<Vec<(u32, &[u8])>> {
    let mut objs = Vec::new();
    let mut i = 0;
    while i < gap.len() {
        if is_ws(gap[i]) {
            i += 1;
            continue;
        }
        if gap[i] == b'%' {
            if gap[i..].starts_with(b"%%EOF") {
                i += 5;
                continue;
            }
            while i < gap.len() && gap[i] != b'\n' && gap[i] != b'\r' {
                i += 1;
            }
            continue;
        }
        if gap[i..].starts_with(b"xref")
            || gap[i..].starts_with(b"trailer")
            || gap[i..].starts_with(b"startxref")
        {
            i = skip_xref_trailer_section(gap, i)?;
            continue;
        }
        let (obj_num, i1) = parse_uint(gap, i)?;
        let i2 = skip_ws(gap, i1);
        let (_gen, i3) = parse_uint(gap, i2)?;
        let i4 = skip_ws(gap, i3);
        if !gap[i4..].starts_with(b"obj") {
            return None;
        }
        let body_start = i4 + 3;
        let end_pos = find_subslice(gap, b"endobj", body_start)?;
        objs.push((obj_num, gap[body_start..end_pos].trim_ascii()));
        i = end_pos + 6;
    }
    Some(objs)
}

pub(super) fn collect_indirect_refs_in_body(body: &[u8], out: &mut HashSet<u32>) {
    let mut i = 0;
    while i < body.len() {
        if body[i].is_ascii_digit()
            && (i == 0 || !body[i - 1].is_ascii_alphanumeric())
            && let Some((num, i1)) = parse_uint(body, i)
        {
            let i2 = skip_ws(body, i1);
            if i2 > i1
                && let Some((_, i3)) = parse_uint(body, i2)
            {
                let i4 = skip_ws(body, i3);
                if i4 > i3 && body.get(i4) == Some(&b'R') && is_boundary(body.get(i4 + 1).copied())
                {
                    out.insert(num);
                    i = i4 + 1;
                    continue;
                }
            }
        }
        i += 1;
    }
}
