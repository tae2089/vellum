use super::super::increment_parse::skip_ws;
use super::super::{find_subslice, is_ws, parse_uint};
use super::MAX_XREF_ENTRIES;

#[derive(Debug, Clone, Copy)]
pub(super) struct XrefTableEntry {
    pub(super) obj_num: u32,
    pub(super) offset: usize,
    pub(super) in_use: bool,
}

pub(super) enum ClassicXrefParse {
    Entries(Vec<XrefTableEntry>),
    LimitExceeded,
    Malformed,
}

pub(super) fn find_next_structural_kw(gap: &[u8], kw: &[u8], mut i: usize) -> Option<usize> {
    while i < gap.len() {
        if gap[i] == b'('
            && let Some(next) = crate::pdf_type3_redact::pdf_parse::skip_pdf_literal(gap, i)
        {
            i = next;
            continue;
        }
        if gap[i..].starts_with(b"stream")
            && (i == 0 || is_ws(gap[i - 1]) || gap[i - 1] == b'>')
            && matches!(gap.get(i + 6), Some(b'\r' | b'\n'))
        {
            i = find_subslice(gap, b"endstream", i + 6)? + 9;
            continue;
        }
        if gap[i..].starts_with(kw)
            && (i == 0 || is_ws(gap[i - 1]))
            && gap.get(i + kw.len()).is_some_and(|b| is_ws(*b))
        {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn normalize_pdf_ws(bytes: &[u8]) -> Vec<u8> {
    bytes
        .trim_ascii()
        .split(|&b| is_ws(b))
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(&b' ')
}

pub(super) fn parse_classic_xref_entries(gap: &[u8]) -> ClassicXrefParse {
    let mut entries = Vec::new();
    let mut from = 0;
    while let Some(pos) = find_next_structural_kw(gap, b"xref", from) {
        let mut i = skip_ws(gap, pos + 4);
        while i < gap.len()
            && !gap[i..].starts_with(b"trailer")
            && !gap[i..].starts_with(b"startxref")
        {
            let Some((start_id, i1)) = parse_uint(gap, i) else {
                return ClassicXrefParse::Malformed;
            };
            let Some((count, i3)) = parse_uint(gap, skip_ws(gap, i1)) else {
                return ClassicXrefParse::Malformed;
            };
            if entries.len().saturating_add(count as usize) > MAX_XREF_ENTRIES {
                return ClassicXrefParse::LimitExceeded;
            }
            i = skip_ws(gap, i3);
            for offset_idx in 0..count {
                let Some((off, a1)) = parse_uint(gap, i) else {
                    return ClassicXrefParse::Malformed;
                };
                let Some((_gen, a3)) = parse_uint(gap, skip_ws(gap, a1)) else {
                    return ClassicXrefParse::Malformed;
                };
                let a4 = skip_ws(gap, a3);
                let Some(&flag) = gap.get(a4) else {
                    return ClassicXrefParse::Malformed;
                };
                if flag != b'n' && flag != b'f' {
                    return ClassicXrefParse::Malformed;
                }
                let Some(obj_num) = start_id.checked_add(offset_idx) else {
                    return ClassicXrefParse::Malformed;
                };
                entries.push(XrefTableEntry {
                    obj_num,
                    offset: off as usize,
                    in_use: flag == b'n',
                });
                i = skip_ws(gap, a4 + 1);
            }
        }
        from = i;
    }
    ClassicXrefParse::Entries(entries)
}

pub(super) fn has_tampered_trailer_root(prev_root: Option<&[u8]>, gap: &[u8]) -> bool {
    let Some(prev_root) = prev_root else {
        return false;
    };
    let norm_prev = normalize_pdf_ws(prev_root);
    let mut from = 0;
    while let Some(pos) = find_next_structural_kw(gap, b"trailer", from) {
        let after = skip_ws(gap, pos + 7);
        if gap[after..].starts_with(b"<<") {
            let slice_end = (after + 4096).min(gap.len());
            if let Some(root_pos) = find_subslice(&gap[after..slice_end], b"/Root", 0) {
                let start = skip_ws(gap, after + root_pos + 5);
                if let Some((_, i1)) = parse_uint(gap, start) {
                    let i2 = skip_ws(gap, i1);
                    if let Some((_, i3)) = parse_uint(gap, i2) {
                        let i4 = skip_ws(gap, i3);
                        if gap.get(i4) == Some(&b'R') {
                            let cur_root = normalize_pdf_ws(&gap[start..=i4]);
                            if cur_root != norm_prev {
                                return true;
                            }
                        }
                    }
                }
            }
        }
        from = pos + 7;
    }
    false
}
