use crate::signature_multi::find_subslice;

pub(crate) fn skip_non_code(pdf: &[u8], i: usize, limit: usize) -> Option<usize> {
    if pdf[i] == b'%' {
        let mut p = i;
        while p < limit && pdf[p] != b'\n' && pdf[p] != b'\r' {
            p += 1;
        }
        return Some(p);
    }
    if pdf[i] == b'(' {
        let mut depth = 1usize;
        let mut p = i + 1;
        while p < limit && depth > 0 {
            if pdf[p] == b'\\' {
                p += 2;
                continue;
            }
            if pdf[p] == b'(' {
                depth += 1;
            } else if pdf[p] == b')' {
                depth -= 1;
            }
            p += 1;
        }
        return Some(p.min(limit));
    }
    None
}

pub(crate) fn skip_stream_end(pdf: &[u8], stream_kw_pos: usize) -> Option<usize> {
    if stream_kw_pos > 0 && pdf[stream_kw_pos - 1].is_ascii_alphanumeric() {
        return None;
    }
    let after = stream_kw_pos + b"stream".len();
    let data_start = if pdf.get(after) == Some(&b'\r') && pdf.get(after + 1) == Some(&b'\n') {
        after + 2
    } else if pdf.get(after) == Some(&b'\n') {
        after + 1
    } else {
        return None;
    };
    find_subslice(pdf, b"endstream", data_start).map(|e| e + b"endstream".len())
}
