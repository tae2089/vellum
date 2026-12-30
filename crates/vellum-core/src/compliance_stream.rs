pub(crate) fn find_subslice(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if needle.is_empty() || from >= haystack.len() || haystack.len() - from < needle.len() {
        return None;
    }
    haystack[from..]
        .windows(needle.len())
        .position(|w| w == needle)
        .map(|rel| from + rel)
}

fn parse_direct_stream_len(dict: &[u8]) -> Option<usize> {
    let mut from = 0;
    while let Some(pos) = find_subslice(dict, b"/Length", from) {
        let after = &dict[pos + b"/Length".len()..];
        let mut i = 0;
        while i < after.len() && after[i].is_ascii_whitespace() {
            i += 1;
        }
        let num_start = i;
        while i < after.len() && after[i].is_ascii_digit() {
            i += 1;
        }
        if i > num_start {
            let mut j = i;
            while j < after.len() && after[j].is_ascii_whitespace() {
                j += 1;
            }
            let gen_start = j;
            while j < after.len() && after[j].is_ascii_digit() {
                j += 1;
            }
            if j > gen_start {
                while j < after.len() && after[j].is_ascii_whitespace() {
                    j += 1;
                }
                if after.get(j) == Some(&b'R') {
                    from = pos + b"/Length".len();
                    continue;
                }
            }
            if let Ok(s) = std::str::from_utf8(&after[num_start..i]) {
                return s.parse::<usize>().ok();
            }
        }
        from = pos + b"/Length".len();
    }
    None
}

fn find_stream_end(pdf: &[u8], dict: &[u8], data_start: usize) -> Option<usize> {
    if let Some(len) = parse_direct_stream_len(dict)
        && let Some(end) = data_start.checked_add(len)
        && end <= pdf.len()
        && let Some(pos) = find_subslice(pdf, b"endstream", end)
    {
        return Some(pos);
    }
    find_subslice(pdf, b"endstream", data_start)
}

/// Extracts non-stream dictionary bytes and XML/Metadata stream bytes without
/// scanning or UTF-8-decoding multi-MB binary image streams (#449).
pub(crate) fn extract_dict_and_xmp_bytes(pdf: &[u8]) -> (Vec<u8>, Vec<u8>) {
    let mut dict_bytes = Vec::with_capacity(pdf.len().min(65_536));
    let mut xmp_bytes = Vec::new();
    let mut pos = 0;

    while pos < pdf.len() {
        let Some(stream_pos) = find_subslice(pdf, b"stream", pos) else {
            dict_bytes.extend_from_slice(&pdf[pos..]);
            break;
        };
        let next_after = pdf.get(stream_pos + 6).copied();
        let prev_before = if stream_pos > 0 {
            pdf.get(stream_pos - 1).copied()
        } else {
            None
        };
        let valid_before = prev_before.is_some_and(|b| b.is_ascii_whitespace() || b == b'>');
        let (data_start, is_valid_eol) = match next_after {
            Some(b'\r') if pdf.get(stream_pos + 7) == Some(&b'\n') => (stream_pos + 8, true),
            Some(b'\n' | b'\r') => (stream_pos + 7, true),
            _ => (stream_pos + 6, false),
        };
        if !valid_before || !is_valid_eol {
            dict_bytes.extend_from_slice(&pdf[pos..stream_pos + 6]);
            pos = stream_pos + 6;
            continue;
        }
        let dict_chunk = &pdf[pos..stream_pos];
        dict_bytes.extend_from_slice(dict_chunk);
        dict_bytes.push(b'\n');

        let Some(end_pos) = find_stream_end(pdf, dict_chunk, data_start) else {
            dict_bytes.extend_from_slice(&pdf[stream_pos..]);
            break;
        };
        let is_xml_meta = (find_subslice(dict_chunk, b"/Subtype", 0).is_some()
            && find_subslice(dict_chunk, b"/XML", 0).is_some())
            || find_subslice(dict_chunk, b"/Metadata", 0).is_some();
        let is_objstm = find_subslice(dict_chunk, b"/ObjStm", 0).is_some();
        let is_flate = find_subslice(dict_chunk, b"/FlateDecode", 0).is_some()
            || find_subslice(dict_chunk, b"/Fl", 0).is_some();
        let stream_slice = &pdf[data_start..end_pos];
        if is_objstm {
            let decoded = if is_flate {
                crate::zlib_inflate::zlib_inflate(stream_slice, 16 * 1024 * 1024).ok()
            } else {
                Some(stream_slice.to_vec())
            };
            if let Some(d) = decoded {
                dict_bytes.extend_from_slice(&d);
                dict_bytes.push(b'\n');
            }
        } else if is_xml_meta {
            let decoded = if is_flate {
                crate::zlib_inflate::zlib_inflate(stream_slice, 16 * 1024 * 1024).ok()
            } else {
                None
            };
            if let Some(d) = decoded {
                xmp_bytes.extend_from_slice(&d);
            } else {
                xmp_bytes.extend_from_slice(stream_slice);
            }
            xmp_bytes.push(b'\n');
        }
        pos = end_pos + b"endstream".len();
    }
    (dict_bytes, xmp_bytes)
}
