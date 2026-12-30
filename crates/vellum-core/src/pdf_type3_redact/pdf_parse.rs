//! Byte-accurate PDF dictionary/value scanner and string helpers for Type 3 redaction.

#[derive(Debug, Clone)]
pub(crate) struct DictEntry {
    pub(crate) key: String,
    pub(crate) key_start: usize,
    pub(crate) val_start: usize,
    pub(crate) val_end: usize,
}

pub(crate) fn latin1_to_string(bytes: &[u8]) -> String {
    bytes.iter().map(|&b| char::from(b)).collect()
}

pub(crate) fn string_to_latin1(s: &str) -> Vec<u8> {
    s.chars().map(|c| (c as u32 & 0xff) as u8).collect()
}

pub(crate) fn is_ws(b: u8) -> bool {
    matches!(b, 0 | 9 | 10 | 12 | 13 | 32)
}

pub(crate) fn is_delim(b: u8) -> bool {
    matches!(
        b,
        b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%'
    )
}

pub(crate) fn skip_ws_comments(bytes: &[u8], mut i: usize) -> usize {
    while i < bytes.len() {
        let b = bytes[i];
        if is_ws(b) {
            i += 1;
        } else if b == b'%' {
            while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
                i += 1;
            }
        } else {
            break;
        }
    }
    i
}

pub(crate) fn find_subslice(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if needle.is_empty() || from + needle.len() > haystack.len() {
        return None;
    }
    haystack[from..]
        .windows(needle.len())
        .position(|w| w == needle)
        .map(|p| p + from)
}

pub(crate) fn skip_pdf_literal(bytes: &[u8], start: usize) -> Option<usize> {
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

pub(crate) fn skip_pdf_value(bytes: &[u8], start: usize, depth: usize) -> Option<usize> {
    if depth > 64 {
        return None;
    }
    let i = skip_ws_comments(bytes, start);
    let b = *bytes.get(i)?;
    if b == b'(' {
        return skip_pdf_literal(bytes, i);
    }
    if b == b'<' {
        if bytes.get(i + 1) == Some(&b'<') {
            return find_dict_end(bytes, i, depth + 1);
        }
        let close = bytes[i + 1..].iter().position(|&c| c == b'>')?;
        return Some(i + 2 + close);
    }
    if b == b'[' {
        let mut p = skip_ws_comments(bytes, i + 1);
        while p < bytes.len() && bytes[p] != b']' {
            p = skip_pdf_value(bytes, p, depth + 1)?;
            p = skip_ws_comments(bytes, p);
        }
        return (bytes.get(p) == Some(&b']')).then_some(p + 1);
    }
    let mut p = i + usize::from(b == b'/');
    while p < bytes.len() && !is_ws(bytes[p]) && !is_delim(bytes[p]) {
        p += 1;
    }
    if b.is_ascii_digit() {
        let p2 = skip_ws_comments(bytes, p);
        let mut g = p2;
        while g < bytes.len() && bytes[g].is_ascii_digit() {
            g += 1;
        }
        if g > p2 {
            let p3 = skip_ws_comments(bytes, g);
            if bytes.get(p3) == Some(&b'R')
                && (p3 + 1 >= bytes.len() || is_ws(bytes[p3 + 1]) || is_delim(bytes[p3 + 1]))
            {
                return Some(p3 + 1);
            }
        }
    }
    Some(p)
}

pub(crate) fn find_dict_end(bytes: &[u8], start: usize, depth: usize) -> Option<usize> {
    if depth > 64 || bytes.get(start..start + 2) != Some(b"<<") {
        return None;
    }
    let mut i = start + 2;
    while i < bytes.len() {
        i = skip_ws_comments(bytes, i);
        if bytes.get(i..i + 2) == Some(b">>") {
            return Some(i + 2);
        }
        let b = *bytes.get(i)?;
        if b == b'(' {
            i = skip_pdf_literal(bytes, i)?;
        } else if b == b'<' && bytes.get(i + 1) == Some(&b'<') {
            i = find_dict_end(bytes, i, depth + 1)?;
        } else if b == b'<' {
            let close = bytes[i + 1..].iter().position(|&c| c == b'>')?;
            i = i + 2 + close;
        } else {
            i += 1;
        }
    }
    None
}

pub(crate) fn decode_name_raw(name: &str) -> String {
    let bytes = name.as_bytes();
    let mut out = String::with_capacity(name.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'#'
            && i + 2 < bytes.len()
            && let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3])
            && let Ok(v) = u8::from_str_radix(hex, 16)
        {
            out.push(char::from(v));
            i += 3;
            continue;
        }
        out.push(char::from(bytes[i]));
        i += 1;
    }
    out
}

pub(crate) fn scan_dict_entries(dict: &str) -> Vec<DictEntry> {
    let bytes = string_to_latin1(dict);
    let mut out = Vec::new();
    let Some(mut i) = find_subslice(&bytes, b"<<", 0).map(|p| p + 2) else {
        return out;
    };
    while i < bytes.len() {
        i = skip_ws_comments(&bytes, i);
        if bytes.get(i..i + 2) == Some(b">>") || bytes.get(i) != Some(&b'/') {
            break;
        }
        let k_start = i;
        i += 1;
        while i < bytes.len() && !is_ws(bytes[i]) && !is_delim(bytes[i]) {
            i += 1;
        }
        let key = decode_name_raw(&latin1_to_string(&bytes[k_start..i]));
        let val_start = skip_ws_comments(&bytes, i);
        let Some(val_end) = skip_pdf_value(&bytes, val_start, 0) else {
            break;
        };
        out.push(DictEntry {
            key,
            key_start: k_start,
            val_start,
            val_end,
        });
        i = val_end;
    }
    out
}

pub(crate) fn get_dict_value(dict: &str, key: &str) -> Option<String> {
    let bytes = string_to_latin1(dict);
    scan_dict_entries(dict)
        .into_iter()
        .find(|e| e.key == key)
        .map(|e| {
            latin1_to_string(&bytes[e.val_start..e.val_end])
                .trim()
                .to_string()
        })
}

pub(crate) fn strip_dict_entry(dict: &str, key: &str) -> (String, usize) {
    let bytes = string_to_latin1(dict);
    let target = decode_name_raw(key);
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for entry in &scan_dict_entries(dict) {
        if entry.key == target {
            let mut k_pos = entry.key_start;
            while k_pos > 0 && is_ws(bytes[k_pos - 1]) {
                k_pos -= 1;
            }
            ranges.push((k_pos, entry.val_end));
        }
    }
    if ranges.is_empty() {
        return (dict.to_string(), 0);
    }
    ranges.sort_by_key(|r| r.0);
    let mut out = Vec::with_capacity(bytes.len());
    let mut cur = 0usize;
    let count = ranges.len();
    for (s, e) in ranges {
        if s >= cur {
            out.extend_from_slice(&bytes[cur..s]);
            cur = e;
        }
    }
    out.extend_from_slice(&bytes[cur..]);
    (latin1_to_string(&out), count)
}

pub(crate) fn parse_ref_num(raw: &str) -> Option<u32> {
    let parts: Vec<&str> = raw.split_whitespace().collect();
    if parts.len() == 3 && parts[2] == "R" && parts[1].chars().all(|c| c.is_ascii_digit()) {
        parts[0].parse().ok()
    } else {
        None
    }
}

pub(crate) fn parse_all_refs(raw: &str) -> Vec<u32> {
    let toks: Vec<&str> = raw
        .split(|c: char| u8::try_from(c).is_ok_and(|b| is_ws(b) || is_delim(b)))
        .filter(|s| !s.is_empty())
        .collect();
    let mut out = Vec::new();
    let mut i = 0usize;
    while i + 2 < toks.len() {
        if toks[i + 2] == "R"
            && toks[i].chars().all(|c| c.is_ascii_digit())
            && toks[i + 1].chars().all(|c| c.is_ascii_digit())
            && let Ok(n) = toks[i].parse::<u32>()
        {
            out.push(n);
            i += 3;
            continue;
        }
        i += 1;
    }
    out
}

pub(crate) struct StreamSplit {
    pub(crate) dict_end: usize,
    pub(crate) data_start: usize,
    pub(crate) data_end: usize,
}

pub(crate) fn split_object_stream(body: &[u8]) -> Option<StreamSplit> {
    let start = skip_ws_comments(body, 0);
    let dict_end = find_dict_end(body, start, 0)?;
    let kw_pos = skip_ws_comments(body, dict_end);
    if body.get(kw_pos..kw_pos + 6) != Some(b"stream") {
        return None;
    }
    let mut data_start = kw_pos + 6;
    if body.get(data_start..data_start + 2) == Some(b"\r\n") {
        data_start += 2;
    } else if matches!(body.get(data_start), Some(b'\n' | b'\r')) {
        data_start += 1;
    } else {
        return None;
    }
    let end_kw = body[data_start..]
        .windows(9)
        .rposition(|w| w == b"endstream")
        .map(|p| p + data_start)?;
    let mut data_end = end_kw;
    if data_end >= data_start + 2 && body.get(data_end - 2..data_end) == Some(b"\r\n") {
        data_end -= 2;
    } else if data_end > data_start && matches!(body.get(data_end - 1), Some(b'\n' | b'\r')) {
        data_end -= 1;
    }
    Some(StreamSplit {
        dict_end,
        data_start,
        data_end,
    })
}

pub(crate) fn tokenize_differences(inner: &str) -> Vec<&str> {
    let bytes = inner.as_bytes();
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < bytes.len() {
        i = skip_ws_comments(bytes, i);
        if i >= bytes.len() {
            break;
        }
        if bytes[i] == b'/' {
            let start = i;
            i += 1;
            while i < bytes.len() && !is_ws(bytes[i]) && !is_delim(bytes[i]) {
                i += 1;
            }
            out.push(&inner[start..i]);
        } else {
            let start = i;
            while i < bytes.len() && !is_ws(bytes[i]) && !is_delim(bytes[i]) {
                i += 1;
            }
            if i > start {
                out.push(&inner[start..i]);
            } else {
                i += 1;
            }
        }
    }
    out
}

pub(crate) fn replace_dict_entry(dict: &str, key: &str, value: &str) -> String {
    let (stripped, _) = strip_dict_entry(dict, key);
    let bytes = string_to_latin1(&stripped);
    let start = skip_ws_comments(&bytes, 0);
    if let Some(dict_end) = find_dict_end(&bytes, start, 0)
        && dict_end >= 2
    {
        let insert_at = dict_end - 2;
        return format!(
            "{} {key} {value} {}",
            latin1_to_string(&bytes[..insert_at]),
            latin1_to_string(&bytes[insert_at..])
        );
    }
    stripped
}
