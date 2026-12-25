use crate::search::TextMatchRange;
use crate::search_index::IndexedSearchQuery;

const SNIPPET_PADDING_CHARS: usize = 20;

pub(crate) fn extract_snippet(chars: &[char], start: usize, len: usize) -> String {
    let from = start.saturating_sub(SNIPPET_PADDING_CHARS);
    let to = (start + len + SNIPPET_PADDING_CHARS).min(chars.len());
    chars[from..to].iter().collect()
}

pub(crate) fn is_word_char(ch: char) -> bool {
    ch.is_alphanumeric() || ch == '_'
}

pub(crate) fn is_whole_word_boundary(chars: &[char], start: usize, len: usize) -> bool {
    let left_ok = start == 0 || !is_word_char(chars[start - 1]);
    let end = start + len;
    let right_ok = end >= chars.len() || !is_word_char(chars[end]);
    left_ok && right_ok
}

pub(crate) fn make_range(
    page_index: u32,
    orig: &[char],
    utf16: &[usize],
    orig_start: usize,
    orig_end: usize,
) -> TextMatchRange {
    let u_start = utf16[orig_start];
    let u_end = utf16[orig_end];
    TextMatchRange {
        page_index,
        start_char: u_start,
        char_len: u_end - u_start,
        snippet: extract_snippet(orig, orig_start, orig_end - orig_start),
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn search_literal_in_view(
    page_index: u32,
    orig: &[char],
    view: &[char],
    view_to_orig: &[usize],
    utf16: &[usize],
    needle: &[char],
    query: &IndexedSearchQuery,
    require_line_break: bool,
    results: &mut Vec<TextMatchRange>,
) {
    let (hay, hay_to_orig): (Vec<char>, Vec<usize>) = if query.case_sensitive {
        (view.to_vec(), view_to_orig.to_vec())
    } else {
        let mut folded = Vec::with_capacity(view.len());
        let mut map = Vec::with_capacity(view.len());
        for (idx, ch) in view.iter().enumerate() {
            for lower in ch.to_lowercase() {
                folded.push(lower);
                map.push(view_to_orig[idx]);
            }
        }
        (folded, map)
    };
    let mut cursor = 0;
    while cursor + needle.len() <= hay.len() {
        if hay[cursor..cursor + needle.len()] == needle[..] {
            let os = hay_to_orig[cursor];
            let oe = hay_to_orig[cursor + needle.len() - 1] + 1;
            let ok_break = !require_line_break || contains_line_break(orig, os, oe);
            if ok_break && (!query.whole_word || is_whole_word_boundary(orig, os, oe - os)) {
                results.push(make_range(page_index, orig, utf16, os, oe));
            }
            cursor += needle.len();
        } else {
            cursor += 1;
        }
    }
}

pub(crate) fn build_collapsed_view(orig: &[char]) -> (Vec<char>, Vec<usize>) {
    let mut out = Vec::with_capacity(orig.len());
    let mut map = Vec::with_capacity(orig.len());
    let mut i = 0;
    while i < orig.len() {
        let ch = orig[i];
        // Collapse hyphenated line break (`-\r?\n`) when surrounded by non-whitespace (#505).
        if ch == '-'
            && i > 0
            && !orig[i - 1].is_whitespace()
            && (orig.get(i + 1) == Some(&'\n')
                || (orig.get(i + 1) == Some(&'\r') && orig.get(i + 2) == Some(&'\n')))
        {
            let nl_end = if orig.get(i + 1) == Some(&'\r') {
                i + 3
            } else {
                i + 2
            };
            if orig.get(nl_end).is_some_and(|c| !c.is_whitespace()) {
                i = nl_end;
                continue;
            }
        }
        // Collapse bare line break (`\r?\n`) between non-whitespace chars (#505).
        if (ch == '\n' || (ch == '\r' && orig.get(i + 1) == Some(&'\n')))
            && i > 0
            && !orig[i - 1].is_whitespace()
        {
            let nl_end = if ch == '\r' { i + 2 } else { i + 1 };
            if orig.get(nl_end).is_some_and(|c| !c.is_whitespace()) {
                i = nl_end;
                continue;
            }
        }
        out.push(ch);
        map.push(i);
        i += 1;
    }
    (out, map)
}

pub(crate) fn contains_line_break(orig: &[char], start: usize, end: usize) -> bool {
    orig[start..end].iter().any(|&c| c == '\n' || c == '\r')
}
