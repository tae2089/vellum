use std::collections::HashMap;

use super::increment_parse::{
    DictEntries, ParsedIncrement, get_entry, has_entry, parse_top_level_dict_entries, skip_ws,
};
use super::{find_subslice, is_ws, parse_uint};

#[derive(Debug, Clone, Copy)]
pub(super) struct XrefTableEntry {
    pub(super) obj_num: u32,
    pub(super) offset: usize,
    pub(super) in_use: bool,
}

fn find_last_trailer_root(pdf: &[u8]) -> Option<Vec<u8>> {
    let mut last_root = None;
    let mut from = 0;
    while let Some(pos) = find_subslice(pdf, b"trailer", from) {
        let after = skip_ws(pdf, pos + 7);
        if pdf[after..].starts_with(b"<<") {
            let slice_end = (after + 4096).min(pdf.len());
            if let Some(root_pos) = find_subslice(&pdf[after..slice_end], b"/Root", 0) {
                let mut r = skip_ws(pdf, after + root_pos + 5);
                if let Some((_, i1)) = parse_uint(pdf, r) {
                    let i2 = skip_ws(pdf, i1);
                    if let Some((_, i3)) = parse_uint(pdf, i2) {
                        let i4 = skip_ws(pdf, i3);
                        if pdf.get(i4) == Some(&b'R') {
                            r = i4 + 1;
                            last_root = Some(pdf[after + root_pos + 5..r].trim_ascii().to_vec());
                        }
                    }
                }
            }
        }
        from = pos + 7;
    }
    last_root
}

fn parse_classic_xref_entries(gap: &[u8]) -> Option<Vec<XrefTableEntry>> {
    let mut entries = Vec::new();
    let mut from = 0;
    while let Some(pos) = find_subslice(gap, b"xref", from) {
        let prev_ok = pos == 0 || is_ws(gap[pos - 1]);
        let next_ok = gap.get(pos + 4).is_some_and(|b| is_ws(*b));
        if !prev_ok || !next_ok {
            from = pos + 4;
            continue;
        }
        let mut i = skip_ws(gap, pos + 4);
        while i < gap.len()
            && !gap[i..].starts_with(b"trailer")
            && !gap[i..].starts_with(b"startxref")
        {
            let (start_id, i1) = parse_uint(gap, i)?;
            let i2 = skip_ws(gap, i1);
            let (count, i3) = parse_uint(gap, i2)?;
            i = skip_ws(gap, i3);
            for offset_idx in 0..count {
                let (off, a1) = parse_uint(gap, i)?;
                let a2 = skip_ws(gap, a1);
                let (_gen, a3) = parse_uint(gap, a2)?;
                let a4 = skip_ws(gap, a3);
                let flag = *gap.get(a4)?;
                if flag != b'n' && flag != b'f' {
                    return None;
                }
                entries.push(XrefTableEntry {
                    obj_num: start_id.checked_add(offset_idx)?,
                    offset: off as usize,
                    in_use: flag == b'n',
                });
                i = skip_ws(gap, a4 + 1);
            }
        }
        from = i;
    }
    Some(entries)
}

fn has_tampered_trailer_root(prev_pdf: &[u8], gap: &[u8]) -> bool {
    let Some(prev_root) = find_last_trailer_root(prev_pdf) else {
        return false;
    };
    let mut from = 0;
    while let Some(pos) = find_subslice(gap, b"trailer", from) {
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
                            let cur_root = gap[start..=i4].trim_ascii();
                            if cur_root != prev_root.as_slice() {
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

/// Validates incremental xref tables, trailer `/Root`, and `/XRef` streams to prevent
/// object-offset remapping, freeing existing objects, or opaque stream spoofing (#859).
pub(super) fn verify_increment_xref_integrity(
    prev_pdf: &[u8],
    gap: &[u8],
    parsed: &ParsedIncrement<'_>,
) -> bool {
    if has_tampered_trailer_root(prev_pdf, gap) {
        return false;
    }
    let Some(xref_entries) = parse_classic_xref_entries(gap) else {
        return false;
    };
    let allowed_offsets: HashMap<u32, usize> = parsed
        .objects
        .iter()
        .map(|&(id, rel_off, _)| (id, prev_pdf.len() + rel_off))
        .collect();
    let prev_root = find_last_trailer_root(prev_pdf);

    for entry in xref_entries {
        if entry.obj_num == 0 {
            continue;
        }
        if !entry.in_use {
            // Freeing an existing object in an incremental signature update is disallowed.
            return false;
        }
        if entry.offset < prev_pdf.len() {
            // Remapping an object number to an offset inside prev_pdf alters prior meaning.
            return false;
        }
        let Some(&expected) = allowed_offsets.get(&entry.obj_num) else {
            return false;
        };
        if entry.offset != expected {
            return false;
        }
    }

    for &(_, _, body) in &parsed.objects {
        if let Some((entries, stream_start)) = parse_top_level_dict_entries(body)
            && get_entry(&entries, b"/Type") == Some(b"/XRef")
            && !is_verifiable_xref_stream(&entries, stream_start.is_some(), prev_root.as_deref())
        {
            return false;
        }
    }
    true
}

fn is_verifiable_xref_stream(
    entries: &DictEntries<'_>,
    has_stream: bool,
    prev_root: Option<&[u8]>,
) -> bool {
    if !has_stream || has_entry(entries, b"/Filter") {
        return false;
    }
    if let (Some(cur), Some(prev)) = (get_entry(entries, b"/Root"), prev_root) {
        let mut norm_cur = cur.to_vec();
        norm_cur.retain(|b| !is_ws(*b));
        let mut norm_prev = prev.to_vec();
        norm_prev.retain(|b| !is_ws(*b));
        if norm_cur != norm_prev {
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use crate::signature_multi::is_signature_only_increment_against;

    fn base_pdf() -> Vec<u8> {
        b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>\nendobj\n4 0 obj\n<< /Length 2 >>\nstream\nhi\nendstream\nendobj\nxref\n0 5\ntrailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n".to_vec()
    }

    #[test]
    fn rejects_xref_remapping_into_prev_pdf() {
        let prev = base_pdf();
        let sig_obj = b"5 0 obj\n<< /Type /Sig /ByteRange [0 1 2 3] /Contents <00> >>\nendobj\n";
        let mut gap = sig_obj.to_vec();
        // Map obj 5 to offset 10 (inside prev_pdf) — must be rejected!
        gap.extend_from_slice(
            b"xref\n5 1\n0000000010 00000 n \ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n",
        );
        assert!(!is_signature_only_increment_against(&prev, &gap));
    }

    #[test]
    fn rejects_xref_freeing_existing_object() {
        let prev = base_pdf();
        let sig_obj = b"5 0 obj\n<< /Type /Sig /ByteRange [0 1 2 3] /Contents <00> >>\nendobj\n";
        let mut gap = sig_obj.to_vec();
        gap.extend_from_slice(
            b"xref\n4 1\n0000000000 00001 f \ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n",
        );
        assert!(!is_signature_only_increment_against(&prev, &gap));
    }

    #[test]
    fn rejects_trailer_root_hijack() {
        let prev = base_pdf();
        let sig_obj = b"5 0 obj\n<< /Type /Sig /ByteRange [0 1 2 3] /Contents <00> >>\nendobj\n";
        let off = prev.len();
        let mut gap = sig_obj.to_vec();
        gap.extend_from_slice(
            format!(
                "xref\n5 1\n{off:010} 00000 n \ntrailer\n<< /Size 6 /Root 9 0 R >>\nstartxref\n0\n%%EOF\n"
            )
            .as_bytes(),
        );
        assert!(!is_signature_only_increment_against(&prev, &gap));
    }

    #[test]
    fn accepts_valid_sig_increment_with_exact_xref_offset() {
        let prev = base_pdf();
        let sig_obj = b"5 0 obj\n<< /Type /Sig /ByteRange [0 1 2 3] /Contents <00> >>\nendobj\n";
        let off = prev.len();
        let mut gap = sig_obj.to_vec();
        gap.extend_from_slice(
            format!(
                "xref\n5 1\n{off:010} 00000 n \ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n"
            )
            .as_bytes(),
        );
        assert!(is_signature_only_increment_against(&prev, &gap));
    }

    #[test]
    fn rejects_filtered_xref_stream_in_increment() {
        let prev = base_pdf();
        let sig_obj = b"5 0 obj\n<< /Type /Sig /ByteRange [0 1 2 3] /Contents <00> >>\nendobj\n";
        let xref_off = prev.len() + sig_obj.len();
        let xref_obj = b"6 0 obj\n<< /Type /XRef /Size 7 /W [1 2 1] /Root 1 0 R /Filter /FlateDecode /Length 4 >>\nstream\n\x00\x00\x00\x00\nendstream\nendobj\n";
        let mut gap = sig_obj.to_vec();
        gap.extend_from_slice(xref_obj);
        gap.extend_from_slice(format!("startxref\n{xref_off}\n%%EOF\n").as_bytes());
        assert!(!is_signature_only_increment_against(&prev, &gap));
    }
}
