use unicode_properties::{GeneralCategoryGroup, UnicodeGeneralCategory};

use crate::search::{TextMatchRange, fold_literal_case};
use crate::search_index::IndexedSearchQuery;

const SNIPPET_PADDING_CHARS: usize = 20;

pub(crate) fn extract_snippet(chars: &[char], start: usize, len: usize) -> String {
    let from = start.saturating_sub(SNIPPET_PADDING_CHARS);
    let to = (start + len + SNIPPET_PADDING_CHARS).min(chars.len());
    chars[from..to].iter().collect()
}

pub(crate) fn is_word_char(ch: char) -> bool {
    ch.is_alphanumeric()
        || ch == '_'
        || (!ch.is_ascii() && ch.general_category_group() == GeneralCategoryGroup::Mark)
}

pub(crate) fn is_whole_word_boundary(chars: &[char], start: usize, len: usize) -> bool {
    // Inspect adjacent characters after the same hyphen joins used by the search views.
    let mut left = start;
    while let Some(hyphen) = joined_hyphen_before(chars, left) {
        left = hyphen;
    }
    if left > 0 && is_word_char(chars[left - 1]) {
        return false;
    }

    let mut right = start + len;
    while right < chars.len() {
        let skip = skip_hyphen_at(chars, right);
        if skip == 0 {
            break;
        }
        right += skip;
    }
    !chars.get(right).is_some_and(|&ch| is_word_char(ch))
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
            for mapped in fold_literal_case(*ch) {
                folded.push(mapped);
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
                cursor += needle.len();
                continue;
            }
        }
        // A rejected match can overlap a valid one starting at the next character.
        cursor += 1;
    }
}

fn is_soft_hyphen_marker(ch: char) -> bool {
    matches!(ch, '\u{0002}' | '\u{00ad}' | '\u{fffe}')
}

fn is_line_separator(ch: char) -> bool {
    matches!(ch, '\n' | '\r' | '\u{2028}')
}

fn newline_len_at(orig: &[char], pos: usize) -> usize {
    match orig.get(pos) {
        Some('\r') if orig.get(pos + 1) == Some(&'\n') => 2,
        Some(&ch) if is_line_separator(ch) => 1,
        _ => 0,
    }
}

fn skip_hyphen_at(orig: &[char], i: usize) -> usize {
    if i == 0 || orig[i - 1].is_whitespace() {
        return 0;
    }
    let ch = orig[i];
    if is_soft_hyphen_marker(ch) {
        let nl = newline_len_at(orig, i + 1);
        let next_idx = i + 1 + nl;
        return if orig.get(next_idx).is_some_and(|c| !c.is_whitespace()) {
            1 + nl
        } else {
            0
        };
    }
    if ch == '-' {
        let nl = newline_len_at(orig, i + 1);
        let next_idx = i + 1 + nl;
        return if nl > 0 && orig.get(next_idx).is_some_and(|c| !c.is_whitespace()) {
            1 + nl
        } else {
            0
        };
    }
    0
}

fn joined_hyphen_before(chars: &[char], end: usize) -> Option<usize> {
    let mut start = end.checked_sub(1)?;
    if chars[start] == '\n' && start > 0 && chars[start - 1] == '\r' {
        start -= 1;
    }
    if is_line_separator(chars[start]) {
        start = start.checked_sub(1)?;
    }
    (skip_hyphen_at(chars, start) == end - start).then_some(start)
}

pub(crate) fn build_collapsed_view(orig: &[char]) -> (Vec<char>, Vec<usize>) {
    let mut out = Vec::with_capacity(orig.len());
    let mut map = Vec::with_capacity(orig.len());
    let mut i = 0;
    while i < orig.len() {
        // Collapse soft and line-end hyphens between non-whitespace characters (#505, #1427).
        let hyphen_skip = skip_hyphen_at(orig, i);
        if hyphen_skip > 0 {
            i += hyphen_skip;
            continue;
        }
        // Collapse a bare line separator between non-whitespace characters (#505).
        let nl = newline_len_at(orig, i);
        if nl > 0
            && i > 0
            && !orig[i - 1].is_whitespace()
            && orig.get(i + nl).is_some_and(|c| !c.is_whitespace())
        {
            i += nl;
            continue;
        }
        out.push(orig[i]);
        map.push(i);
        i += 1;
    }
    (out, map)
}

fn is_inline_ws(ch: char) -> bool {
    matches!(ch, ' ' | '\t')
}

/// Collapses soft/line-end hyphens and maps line separators with neighboring spaces
/// or tabs to one ASCII space so cross-line phrase searches match (#1427).
pub(crate) fn build_spaced_view(orig: &[char]) -> (Vec<char>, Vec<usize>) {
    let mut out = Vec::with_capacity(orig.len());
    let mut map = Vec::with_capacity(orig.len());
    let mut i = 0;
    while i < orig.len() {
        let hyphen_skip = skip_hyphen_at(orig, i);
        if hyphen_skip > 0 {
            i += hyphen_skip;
            continue;
        }
        let mut peek = i;
        while peek < orig.len() && is_inline_ws(orig[peek]) {
            peek += 1;
        }
        let nl = newline_len_at(orig, peek);
        if nl > 0 {
            let mut end = peek + nl;
            while end < orig.len() {
                let next_nl = newline_len_at(orig, end);
                if next_nl > 0 {
                    end += next_nl;
                } else if is_inline_ws(orig[end]) {
                    end += 1;
                } else {
                    break;
                }
            }
            out.push(' ');
            map.push(i);
            i = end;
            continue;
        }
        out.push(orig[i]);
        map.push(i);
        i += 1;
    }
    (out, map)
}

pub(crate) fn contains_line_break(orig: &[char], start: usize, end: usize) -> bool {
    orig[start..end]
        .iter()
        .any(|&ch| is_line_separator(ch) || is_soft_hyphen_marker(ch))
}

pub(crate) fn sort_and_dedup_page_hits(results: &mut Vec<TextMatchRange>, page_start: usize) {
    if results.len() <= page_start + 1 {
        return;
    }
    let mut page_hits: Vec<_> = results.drain(page_start..).collect();
    page_hits.sort_by_key(|hit| (hit.start_char, hit.char_len));
    page_hits.dedup_by_key(|hit| (hit.start_char, hit.char_len));
    results.extend(page_hits);
}
