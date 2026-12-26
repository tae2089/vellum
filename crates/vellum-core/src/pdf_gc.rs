use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};

use serde::{Deserialize, Serialize};

use crate::sha256::{Sha256, digest_hex};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateStreamMapping {
    pub duplicate_obj: u32,
    pub canonical_obj: u32,
    pub sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfGcReport {
    pub total_objects: usize,
    pub reachable_objects: usize,
    pub unreachable_object_numbers: Vec<u32>,
    pub duplicate_streams: Vec<DuplicateStreamMapping>,
}

fn find_bytes(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    let nlen = needle.len();
    if nlen == 0 || from >= haystack.len() || haystack.len() - from < nlen {
        return None;
    }
    let first = needle[0];
    let rest = &needle[1..];
    let limit = haystack.len() - nlen;
    let mut i = from;
    while i <= limit {
        let rel = haystack[i..=limit].iter().position(|&b| b == first)?;
        let pos = i + rel;
        if haystack[pos + 1..pos + nlen] == *rest {
            return Some(pos);
        }
        i = pos + 1;
    }
    None
}

fn is_ws(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\r' | b'\n' | 0x0c | 0x00)
}

fn parse_indirect_objects(pdf: &[u8]) -> BTreeMap<u32, &[u8]> {
    let mut map = BTreeMap::new();
    let mut i = 0;
    while i < pdf.len() {
        if pdf[i].is_ascii_digit() {
            let at_boundary = i == 0 || !pdf[i - 1].is_ascii_alphanumeric();
            if at_boundary
                && let Some((obj_num, header_end)) = parse_obj_header(pdf, i)
                && let Some(end_pos) = find_bytes(pdf, b"endobj", header_end)
            {
                let body = &pdf[header_end..end_pos];
                map.insert(obj_num, body);
                i = end_pos + b"endobj".len();
                continue;
            }
        }
        i += 1;
    }
    map
}

fn parse_uint(bytes: &[u8], mut i: usize) -> Option<(u32, usize)> {
    let start = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == start {
        return None;
    }
    let s = std::str::from_utf8(&bytes[start..i]).ok()?;
    let val = s.parse::<u32>().ok()?;
    Some((val, i))
}

fn skip_ws(bytes: &[u8], mut i: usize) -> usize {
    while i < bytes.len() && is_ws(bytes[i]) {
        i += 1;
    }
    i
}

fn parse_obj_header(bytes: &[u8], start: usize) -> Option<(u32, usize)> {
    let (obj_num, i1) = parse_uint(bytes, start)?;
    let i2 = skip_ws(bytes, i1);
    if i2 == i1 {
        return None;
    }
    let (_gen, i3) = parse_uint(bytes, i2)?;
    let i4 = skip_ws(bytes, i3);
    if i4 == i3 || !bytes[i4..].starts_with(b"obj") {
        return None;
    }
    let after = i4 + 3;
    if bytes.get(after).is_some_and(|b| !is_ws(*b) && *b != b'<') {
        return None;
    }
    Some((obj_num, after))
}

fn extract_refs(slice: &[u8]) -> Vec<u32> {
    let mut refs = Vec::new();
    let mut i = 0;
    while i < slice.len() {
        if slice[i].is_ascii_digit()
            && (i == 0 || !slice[i - 1].is_ascii_alphanumeric())
            && let Some((obj_num, i1)) = parse_uint(slice, i)
        {
            let i2 = skip_ws(slice, i1);
            if i2 > i1
                && let Some((_gen, i3)) = parse_uint(slice, i2)
            {
                let i4 = skip_ws(slice, i3);
                if i4 > i3
                    && slice.get(i4) == Some(&b'R')
                    && slice.get(i4 + 1).is_none_or(|b| !b.is_ascii_alphanumeric())
                {
                    refs.push(obj_num);
                    i = i4 + 1;
                    continue;
                }
            }
        }
        i += 1;
    }
    refs
}

fn push_dict_roots(window: &[u8], roots: &mut Vec<u32>) {
    for key in [
        b"/Root".as_slice(),
        b"/Info".as_slice(),
        b"/Encrypt".as_slice(),
    ] {
        if let Some(kpos) = find_bytes(window, key, 0) {
            let slice = &window[kpos + key.len()..];
            if let Some(r) = extract_refs(slice).first().copied() {
                roots.push(r);
            }
        }
    }
}

fn is_xref_stream_dict(dict: &[u8]) -> bool {
    let Some(tpos) = find_bytes(dict, b"/Type", 0) else {
        return false;
    };
    let after = skip_ws(dict, tpos + b"/Type".len());
    dict[after..].starts_with(b"/XRef")
        && dict
            .get(after + b"/XRef".len())
            .is_none_or(|b| !b.is_ascii_alphanumeric())
}

fn extract_trailer_roots(pdf: &[u8], objects: &BTreeMap<u32, &[u8]>) -> Vec<u32> {
    let mut roots = Vec::new();
    let mut from = 0;
    while let Some(pos) = find_bytes(pdf, b"trailer", from) {
        let end = find_bytes(pdf, b">>", pos).map_or(pdf.len(), |p| (p + 2).min(pdf.len()));
        push_dict_roots(&pdf[pos..end], &mut roots);
        from = end;
    }
    // Also read trailer keys from cross-reference stream (/Type /XRef) objects (#446).
    for body in objects.values() {
        let dict = dict_portion(body);
        if is_xref_stream_dict(dict) {
            push_dict_roots(dict, &mut roots);
        }
    }
    roots
}

fn normalize_dict_key(dict: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(dict.len());
    let mut in_ws = false;
    for &b in dict {
        if is_ws(b) {
            if !out.is_empty() {
                in_ws = true;
            }
            continue;
        }
        if in_ws {
            out.push(b' ');
            in_ws = false;
        }
        out.push(b);
    }
    out
}

fn extract_stream_payload(body: &[u8]) -> Option<&[u8]> {
    let sp = find_bytes(body, b"stream", 0)?;
    if sp > 0 && body[sp - 1].is_ascii_alphabetic() {
        return None;
    }
    let mut data_start = sp + b"stream".len();
    if body.get(data_start) == Some(&b'\r') {
        data_start += 1;
    }
    if body.get(data_start) == Some(&b'\n') {
        data_start += 1;
    }
    let end_pos = find_bytes(body, b"endstream", data_start)?;
    let mut slice = &body[data_start..end_pos];
    while matches!(slice.last(), Some(b'\n' | b'\r')) {
        slice = &slice[..slice.len() - 1];
    }
    Some(slice)
}

fn dict_portion(body: &[u8]) -> &[u8] {
    find_bytes(body, b"stream", 0).map_or(body, |pos| &body[..pos])
}

type StreamEntry<'a> = (u32, &'a [u8], &'a [u8]);

/// Analyzes indirect PDF objects for BFS reachability from trailer / XRef-stream roots
/// and detects duplicate stream objects by hashing normalized dictionary + payload (#446).
#[must_use]
pub fn analyze_pdf_gc(pdf_bytes: &[u8]) -> PdfGcReport {
    let objects = parse_indirect_objects(pdf_bytes);
    let roots = extract_trailer_roots(pdf_bytes, &objects);

    // If no root can be identified, avoid falsely flagging live objects as unreachable (#446).
    let (visited, unreachable_object_numbers) = if roots.is_empty() {
        (
            objects.keys().copied().collect::<BTreeSet<u32>>(),
            Vec::new(),
        )
    } else {
        let mut visited = BTreeSet::new();
        let mut queue = VecDeque::new();
        for r in roots {
            if objects.contains_key(&r) && visited.insert(r) {
                queue.push_back(r);
            }
        }
        while let Some(obj_num) = queue.pop_front() {
            if let Some(body) = objects.get(&obj_num) {
                for target in extract_refs(dict_portion(body)) {
                    if objects.contains_key(&target) && visited.insert(target) {
                        queue.push_back(target);
                    }
                }
            }
        }
        let unreachable = objects
            .keys()
            .copied()
            .filter(|id| !visited.contains(id))
            .collect();
        (visited, unreachable)
    };

    // Two-stage length bucketing skips SHA-256 completely for unique-length streams (#1412).
    let mut by_length: HashMap<usize, Vec<StreamEntry<'_>>> = HashMap::new();
    for (&obj_num, body) in &objects {
        if !visited.contains(&obj_num) {
            continue;
        }
        if let Some(payload) = extract_stream_payload(body) {
            by_length.entry(payload.len()).or_default().push((
                obj_num,
                dict_portion(body),
                payload,
            ));
        }
    }

    let mut duplicate_streams = Vec::new();
    for bucket in by_length.into_values() {
        if bucket.len() < 2 {
            continue;
        }
        let mut seen_hashes: HashMap<(Vec<u8>, [u8; 32]), u32> = HashMap::new();
        for (obj_num, dict, payload) in bucket {
            let norm_dict = normalize_dict_key(dict);
            let mut hasher = Sha256::new();
            hasher.update(payload);
            let digest = hasher.finalize();
            let key = (norm_dict, digest);
            if let Some(&canonical_obj) = seen_hashes.get(&key) {
                duplicate_streams.push(DuplicateStreamMapping {
                    duplicate_obj: obj_num,
                    canonical_obj,
                    sha256: digest_hex(&digest),
                });
            } else {
                seen_hashes.insert(key, obj_num);
            }
        }
    }
    duplicate_streams.sort_by_key(|m| m.duplicate_obj);

    PdfGcReport {
        total_objects: objects.len(),
        reachable_objects: visited.len(),
        unreachable_object_numbers,
        duplicate_streams,
    }
}
