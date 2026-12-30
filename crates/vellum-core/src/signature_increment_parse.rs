use std::collections::HashSet;

use super::{find_subslice, is_boundary, is_ws, parse_uint};

pub(super) type DictEntries<'a> = Vec<(&'a [u8], &'a [u8])>;

pub(super) fn skip_ws(bytes: &[u8], mut i: usize) -> usize {
    while i < bytes.len() && is_ws(bytes[i]) {
        i += 1;
    }
    i
}

fn skip_ws_and_comments(bytes: &[u8], mut i: usize) -> usize {
    while i < bytes.len() {
        if is_ws(bytes[i]) {
            i += 1;
        } else if bytes[i] == b'%' && !bytes[i..].starts_with(b"%%EOF") {
            while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
                i += 1;
            }
        } else {
            break;
        }
    }
    i
}

fn skip_literal_string(bytes: &[u8], start: usize) -> Option<usize> {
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
    (depth == 0).then_some(i)
}

fn skip_balanced_dict(bytes: &[u8], start: usize) -> Option<usize> {
    if !bytes[start..].starts_with(b"<<") {
        return None;
    }
    let mut i = start + 2;
    let mut depth = 1usize;
    while i < bytes.len() && depth > 0 {
        match bytes[i] {
            b'%' => {
                while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
                    i += 1;
                }
            }
            b'(' => i = skip_literal_string(bytes, i)?,
            b'<' if bytes.get(i + 1) == Some(&b'<') => {
                depth += 1;
                i += 2;
            }
            b'>' if bytes.get(i + 1) == Some(&b'>') => {
                depth -= 1;
                i += 2;
            }
            _ => i += 1,
        }
    }
    (depth == 0).then_some(i)
}

fn skip_balanced_array(bytes: &[u8], start: usize) -> Option<usize> {
    if bytes.get(start) != Some(&b'[') {
        return None;
    }
    let mut i = start + 1;
    let mut depth = 1usize;
    while i < bytes.len() && depth > 0 {
        match bytes[i] {
            b'%' => {
                while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
                    i += 1;
                }
            }
            b'(' => i = skip_literal_string(bytes, i)?,
            b'[' => {
                depth += 1;
                i += 1;
            }
            b']' => {
                depth -= 1;
                i += 1;
            }
            _ => i += 1,
        }
    }
    (depth == 0).then_some(i)
}

fn skip_hex_string(bytes: &[u8], start: usize) -> Option<usize> {
    if bytes.get(start) != Some(&b'<') {
        return None;
    }
    let end = find_subslice(bytes, b">", start + 1)?;
    Some(end + 1)
}

fn skip_name_token(bytes: &[u8], start: usize) -> Option<usize> {
    if bytes.get(start) != Some(&b'/') {
        return None;
    }
    let mut i = start + 1;
    while i < bytes.len() && !is_ws(bytes[i]) {
        if matches!(
            bytes[i],
            b'<' | b'>' | b'[' | b']' | b'(' | b')' | b'/' | b'{' | b'}' | b'%'
        ) {
            break;
        }
        i += 1;
    }
    (i > start + 1).then_some(i)
}

fn read_pdf_value_end(bytes: &[u8], start: usize) -> Option<usize> {
    let b = *bytes.get(start)?;
    if b == b'<' {
        if bytes.get(start + 1) == Some(&b'<') {
            return skip_balanced_dict(bytes, start);
        }
        return skip_hex_string(bytes, start);
    }
    if b == b'[' {
        return skip_balanced_array(bytes, start);
    }
    if b == b'(' {
        return skip_literal_string(bytes, start);
    }
    if b == b'/' {
        return skip_name_token(bytes, start);
    }
    if b.is_ascii_digit()
        && let Some((_, i1)) = parse_uint(bytes, start)
    {
        let i2 = skip_ws(bytes, i1);
        if i2 > i1
            && let Some((_, i3)) = parse_uint(bytes, i2)
        {
            let i4 = skip_ws(bytes, i3);
            if i4 > i3 && bytes.get(i4) == Some(&b'R') && is_boundary(bytes.get(i4 + 1).copied()) {
                return Some(i4 + 1);
            }
        }
    }
    let mut i = start;
    while i < bytes.len() && !is_ws(bytes[i]) {
        if matches!(
            bytes[i],
            b'<' | b'>' | b'[' | b']' | b'(' | b')' | b'/' | b'{' | b'}' | b'%'
        ) {
            break;
        }
        i += 1;
    }
    (i > start).then_some(i)
}

/// Strictly parses a PDF object's top-level dictionary entries (`<< /Key Val ... >>`) (#592).
/// Rejects malformed/unbalanced dicts, duplicate top-level keys, and non-stream trailing junk.
pub(super) fn parse_top_level_dict_entries(
    body: &[u8],
) -> Option<(DictEntries<'_>, Option<usize>)> {
    let mut i = skip_ws_and_comments(body, 0);
    if !body[i..].starts_with(b"<<") {
        return None;
    }
    i += 2;
    let mut entries: DictEntries<'_> = Vec::new();
    loop {
        i = skip_ws_and_comments(body, i);
        if body[i..].starts_with(b">>") {
            i += 2;
            break;
        }
        if body.get(i) != Some(&b'/') {
            return None;
        }
        let key_end = skip_name_token(body, i)?;
        let key = &body[i..key_end];
        if entries.iter().any(|(k, _)| *k == key) {
            return None;
        }
        i = skip_ws_and_comments(body, key_end);
        let val_end = read_pdf_value_end(body, i)?;
        entries.push((key, body[i..val_end].trim_ascii()));
        i = val_end;
    }
    let tail = skip_ws_and_comments(body, i);
    if tail == body.len() {
        return Some((entries, None));
    }
    if body[tail..].starts_with(b"stream") && matches!(body.get(tail + 6), Some(b'\r' | b'\n')) {
        let mut ds = tail + 6;
        if body.get(ds) == Some(&b'\r') {
            ds += 1;
        }
        if body.get(ds) == Some(&b'\n') {
            ds += 1;
        }
        return Some((entries, Some(ds)));
    }
    None
}

pub(super) fn get_entry<'a>(entries: &[(&'a [u8], &'a [u8])], key: &[u8]) -> Option<&'a [u8]> {
    entries.iter().find(|(k, _)| *k == key).map(|(_, v)| *v)
}

pub(super) fn has_entry(entries: &[(&[u8], &[u8])], key: &[u8]) -> bool {
    entries.iter().any(|(k, _)| *k == key)
}

fn find_obj_end(gap: &[u8], body_start: usize) -> Option<usize> {
    let mut scan = body_start;
    while scan < gap.len() {
        if gap[scan] == b'(' {
            scan = crate::pdf_type3_redact::pdf_parse::skip_pdf_literal(gap, scan)?;
            continue;
        }
        if gap[scan..].starts_with(b"stream")
            && (scan == body_start || is_ws(gap[scan - 1]) || gap[scan - 1] == b'>')
            && matches!(gap.get(scan + 6), Some(b'\r' | b'\n'))
        {
            let mut ds = scan + 6 + usize::from(gap.get(scan + 6) == Some(&b'\r'));
            if gap.get(ds) == Some(&b'\n') {
                ds += 1;
            }
            let dict = &gap[body_start..scan];
            let from = find_subslice(dict, b"/Length", 0)
                .and_then(|p| parse_uint(dict, skip_ws_and_comments(dict, p + 7)))
                .filter(|&(_, q)| !dict[q..].starts_with(b" 0 R"))
                .and_then(|(len, _)| ds.checked_add(len as usize))
                .filter(|&end| end <= gap.len())
                .unwrap_or(ds);
            scan = find_subslice(gap, b"endstream", from)
                .or_else(|| find_subslice(gap, b"endstream", ds))?
                + 9;
            continue;
        }
        if gap[scan..].starts_with(b"endobj")
            && (scan == body_start || is_boundary(Some(gap[scan - 1])))
        {
            return Some(scan);
        }
        scan += 1;
    }
    None
}

fn skip_xref_table_body(gap: &[u8], mut i: usize) -> Option<usize> {
    i = skip_ws(gap, i);
    while i < gap.len() {
        if gap[i..].starts_with(b"trailer") || gap[i..].starts_with(b"startxref") {
            return Some(i);
        }
        if gap[i].is_ascii_digit() || is_ws(gap[i]) || gap[i] == b'n' || gap[i] == b'f' {
            i += 1;
        } else {
            return None;
        }
    }
    None
}

pub(super) struct ParsedIncrement<'a> {
    pub(super) objects: Vec<(u32, usize, &'a [u8])>,
    pub(super) startxref_offsets: HashSet<usize>,
}

pub(super) enum ParseIncrementResult<'a> {
    Parsed(ParsedIncrement<'a>),
    LimitExceeded(usize),
    Malformed,
}

fn skip_xref_trailer_section(gap: &[u8], mut i: usize) -> Option<(usize, usize)> {
    if gap[i..].starts_with(b"xref") {
        i = skip_xref_table_body(gap, i + 4)?;
    }
    if gap[i..].starts_with(b"trailer") {
        i = skip_ws_and_comments(gap, i + 7);
        i = skip_balanced_dict(gap, i)?;
        i = skip_ws_and_comments(gap, i);
    }
    if gap[i..].starts_with(b"startxref") {
        i = skip_ws(gap, i + 9);
        let (startxref_offset, after_num) = parse_uint(gap, i)?;
        i = skip_ws(gap, after_num);
        if !gap[i..].starts_with(b"%%EOF") {
            return None;
        }
        return Some((i + 5, startxref_offset as usize));
    }
    None
}

/// Strictly parses ALL incremental object updates across `xref/trailer/startxref/%%EOF` (#467, #592, #642),
/// capping the number of parsed objects so callers stay bounded in linear time (#1278).
pub(super) fn parse_increment_objects_capped(
    gap: &[u8],
    max_objects: usize,
) -> ParseIncrementResult<'_> {
    let mut objects = Vec::new();
    let mut startxref_offsets = HashSet::new();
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
            let Some((next_i, xref_offset)) = skip_xref_trailer_section(gap, i) else {
                return ParseIncrementResult::Malformed;
            };
            startxref_offsets.insert(xref_offset);
            i = next_i;
            continue;
        }
        let obj_offset = i;
        let Some((obj_num, i1)) = parse_uint(gap, i) else {
            return ParseIncrementResult::Malformed;
        };
        let i2 = skip_ws(gap, i1);
        let Some((_gen, i3)) = parse_uint(gap, i2) else {
            return ParseIncrementResult::Malformed;
        };
        let i4 = skip_ws(gap, i3);
        if !gap[i4..].starts_with(b"obj") || !is_boundary(gap.get(i4 + 3).copied()) {
            return ParseIncrementResult::Malformed;
        }
        let body_start = i4 + 3;
        let Some(end_pos) = find_obj_end(gap, body_start) else {
            return ParseIncrementResult::Malformed;
        };
        if objects.len() >= max_objects {
            return ParseIncrementResult::LimitExceeded(objects.len() + 1);
        }
        objects.push((obj_num, obj_offset, gap[body_start..end_pos].trim_ascii()));
        i = end_pos + 6;
    }
    ParseIncrementResult::Parsed(ParsedIncrement {
        objects,
        startxref_offsets,
    })
}
