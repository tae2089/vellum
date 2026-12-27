use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::signature_multi::find_subslice;

pub const MAX_SIGNATURE_CANDIDATES: usize = 256;
pub(crate) const MAX_BYTE_RANGE_ARRAY_LEN: usize = 128;
pub(crate) const SIG_DICT_SCAN_WINDOW: usize = 128 * 1024;

/// Telemetry for linear-time signature candidate scanning (#1721).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignatureScanStats {
    pub candidates_inspected: usize,
    pub candidates_rejected: usize,
    pub dict_bytes_scanned: usize,
    pub dict_cache_hits: usize,
    pub candidate_limit_exceeded: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CachedDictSpan {
    ValidSig { dict_end: usize },
    NotSig,
    Unclosed,
}

#[derive(Debug, Default)]
pub(crate) struct DictSpanCache {
    spans: HashMap<usize, CachedDictSpan>,
    no_endstream_from: Option<usize>,
}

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
                p = (p + 2).min(limit);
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

pub(crate) fn skip_stream_end_cached(
    pdf: &[u8],
    stream_kw_pos: usize,
    cache: &mut DictSpanCache,
) -> Option<usize> {
    if stream_kw_pos > 0
        && (pdf[stream_kw_pos - 1].is_ascii_alphanumeric() || pdf[stream_kw_pos - 1] == b'/')
    {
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
    if let Some(fail_pos) = cache.no_endstream_from
        && data_start >= fail_pos
    {
        return Some(pdf.len());
    }
    if let Some(e) = find_subslice(pdf, b"endstream", data_start) {
        Some(e + b"endstream".len())
    } else {
        cache.no_endstream_from = Some(data_start);
        Some(pdf.len())
    }
}

/// Updates `dict_stack` across `[from, to)` while skipping binary `stream ... endstream`,
/// `(...)` literal strings, and `%` comments. Returns the cursor position reached; when a
/// skipped region extends past `to`, the returned index is `> to` so callers skip candidates
/// located inside non-code regions in O(1).
pub(crate) fn advance_dict_stack_skipping(
    pdf: &[u8],
    from: usize,
    to: usize,
    stack: &mut Vec<usize>,
    cache: &mut DictSpanCache,
) -> usize {
    let mut i = from;
    while i < to {
        if let Some(next) = skip_non_code(pdf, i, pdf.len()) {
            i = next;
        } else if pdf[i] == b's'
            && pdf[i..].starts_with(b"stream")
            && let Some(end) = skip_stream_end_cached(pdf, i, cache)
        {
            i = end;
        } else if pdf[i] == b'<' && i + 1 < to && pdf[i + 1] == b'<' {
            stack.push(i);
            i += 2;
        } else if pdf[i] == b'>' && i + 1 < to && pdf[i + 1] == b'>' {
            stack.pop();
            i += 2;
        } else {
            i += 1;
        }
    }
    i
}

fn has_type_sig(dict_slice: &[u8]) -> bool {
    let mut from = 0;
    while let Some(pos) = find_subslice(dict_slice, b"/Type", from) {
        let mut i = pos + b"/Type".len();
        while i < dict_slice.len() && dict_slice[i].is_ascii_whitespace() {
            i += 1;
        }
        if dict_slice[i..].starts_with(b"/Sig") {
            let after = dict_slice.get(i + 4).copied();
            let is_boundary = after.is_none_or(|b| {
                b.is_ascii_whitespace() || matches!(b, b'/' | b'<' | b'>' | b'[' | b']')
            });
            if is_boundary {
                return true;
            }
        }
        from = pos + b"/Type".len();
    }
    false
}

/// Inspects the enclosing dictionary for `dict_start` at most once and caches the result
/// so repeated rejected `/ByteRange` candidates in the same dict run in O(1) (#1721).
pub(crate) fn inspect_enclosing_sig_dict(
    pdf: &[u8],
    dict_start: usize,
    byte_range_pos: usize,
    cache: &mut DictSpanCache,
    stats: &mut SignatureScanStats,
) -> Option<(usize, usize)> {
    if let Some(&cached) = cache.spans.get(&dict_start) {
        stats.dict_cache_hits = stats.dict_cache_hits.saturating_add(1);
        return match cached {
            CachedDictSpan::ValidSig { dict_end } => Some((dict_start, dict_end)),
            CachedDictSpan::NotSig | CachedDictSpan::Unclosed => None,
        };
    }

    let fwd_limit = byte_range_pos
        .saturating_add(SIG_DICT_SCAN_WINDOW)
        .min(pdf.len());
    let mut fwd_depth = 1usize;
    let mut j = dict_start + 2;
    let mut dict_end = None;
    let mut hit_endobj = false;
    while j < fwd_limit {
        if let Some(next) = skip_non_code(pdf, j, fwd_limit) {
            j = next;
        } else if pdf[j] == b'<' && j + 1 < fwd_limit && pdf[j + 1] == b'<' {
            fwd_depth += 1;
            j += 2;
        } else if pdf[j] == b'>' && j + 1 < fwd_limit && pdf[j + 1] == b'>' {
            fwd_depth -= 1;
            j += 2;
            if fwd_depth == 0 {
                dict_end = Some(j);
                break;
            }
        } else if pdf[j] == b'e' && pdf[j..].starts_with(b"endobj") {
            hit_endobj = true;
            break;
        } else {
            j += 1;
        }
    }
    stats.dict_bytes_scanned = stats
        .dict_bytes_scanned
        .saturating_add(j.saturating_sub(dict_start + 2));

    let Some(end) = dict_end else {
        if hit_endobj
            || fwd_limit >= dict_start.saturating_add(SIG_DICT_SCAN_WINDOW)
            || fwd_limit == pdf.len()
        {
            cache.spans.insert(dict_start, CachedDictSpan::Unclosed);
        }
        return None;
    };

    let dict = &pdf[dict_start..end];
    let is_sig = find_subslice(dict, b"/Contents", 0).is_some()
        && (has_type_sig(dict) || find_subslice(dict, b"/SubFilter", 0).is_some());
    if is_sig {
        cache
            .spans
            .insert(dict_start, CachedDictSpan::ValidSig { dict_end: end });
        Some((dict_start, end))
    } else {
        cache.spans.insert(dict_start, CachedDictSpan::NotSig);
        None
    }
}

pub(crate) fn parse_byte_range_bounded(pdf: &[u8], after_key: usize) -> Option<[usize; 4]> {
    let mut i = after_key;
    let ws_limit = after_key
        .saturating_add(MAX_BYTE_RANGE_ARRAY_LEN)
        .min(pdf.len());
    while i < ws_limit && pdf[i].is_ascii_whitespace() {
        i += 1;
    }
    if i >= pdf.len() || pdf[i] != b'[' {
        return None;
    }
    let close_limit = (i + 1)
        .saturating_add(MAX_BYTE_RANGE_ARRAY_LEN)
        .min(pdf.len());
    let close = find_subslice(&pdf[..close_limit], b"]", i + 1)?;
    let inner = std::str::from_utf8(&pdf[i + 1..close]).ok()?;
    let nums: Vec<usize> = inner
        .split_ascii_whitespace()
        .map(str::parse::<usize>)
        .collect::<Result<Vec<_>, _>>()
        .ok()?;
    if nums.len() != 4 {
        return None;
    }
    Some([nums[0], nums[1], nums[2], nums[3]])
}
