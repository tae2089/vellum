use std::collections::BTreeMap;

use super::{
    ComplianceIssue, ComplianceProfile, ComplianceSeverity, contains_pdf_name, find_subslice,
    is_token_boundary,
};

fn parse_uint_ascii(bytes: &[u8], mut i: usize) -> Option<(u32, usize)> {
    let start = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == start {
        return None;
    }
    let s = std::str::from_utf8(&bytes[start..i]).ok()?;
    Some((s.parse::<u32>().ok()?, i))
}

fn skip_ws_ascii(bytes: &[u8], mut i: usize) -> usize {
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    i
}

fn parse_obj_header_ascii(bytes: &[u8], start: usize) -> Option<(u32, usize)> {
    let (obj_num, i1) = parse_uint_ascii(bytes, start)?;
    let i2 = skip_ws_ascii(bytes, i1);
    if i2 == i1 {
        return None;
    }
    let (_gen, i3) = parse_uint_ascii(bytes, i2)?;
    let i4 = skip_ws_ascii(bytes, i3);
    if i4 == i3 || !bytes[i4..].starts_with(b"obj") {
        return None;
    }
    let after = i4 + 3;
    if bytes
        .get(after)
        .is_some_and(|b| !b.is_ascii_whitespace() && *b != b'<')
    {
        return None;
    }
    Some((obj_num, after))
}

fn parse_object_dict_map(pdf: &[u8]) -> BTreeMap<u32, &[u8]> {
    let mut map = BTreeMap::new();
    let mut i = 0;
    while i < pdf.len() {
        if pdf[i].is_ascii_digit() {
            let at_boundary = i == 0 || !pdf[i - 1].is_ascii_alphanumeric();
            if at_boundary
                && let Some((obj_num, header_end)) = parse_obj_header_ascii(pdf, i)
                && let Some(end_pos) = find_subslice(pdf, b"endobj", header_end)
            {
                let body = &pdf[header_end..end_pos];
                let dict = find_subslice(body, b"stream", 0).map_or(body, |sp| &body[..sp]);
                map.insert(obj_num, dict);
                i = end_pos + b"endobj".len();
                continue;
            }
        }
        i += 1;
    }
    map
}

fn has_key_with_name(dict: &[u8], key: &[u8], name: &[u8]) -> bool {
    let mut from = 0;
    while let Some(pos) = find_subslice(dict, key, from) {
        let after = skip_ws_ascii(dict, pos + key.len());
        if dict[after..].starts_with(name)
            && is_token_boundary(dict.get(after + name.len()).copied())
        {
            return true;
        }
        from = pos + key.len();
    }
    false
}

fn parse_indirect_ref_after(slice: &[u8]) -> Option<u32> {
    let i0 = skip_ws_ascii(slice, 0);
    let (obj_num, i1) = parse_uint_ascii(slice, i0)?;
    let i2 = skip_ws_ascii(slice, i1);
    if i2 == i1 {
        return None;
    }
    let (_gen, i3) = parse_uint_ascii(slice, i2)?;
    let i4 = skip_ws_ascii(slice, i3);
    if i4 > i3 && slice.get(i4) == Some(&b'R') && is_token_boundary(slice.get(i4 + 1).copied()) {
        return Some(obj_num);
    }
    None
}

fn has_embedded_font_stream(dict: &[u8]) -> bool {
    contains_pdf_name(dict, b"/FontFile")
        || contains_pdf_name(dict, b"/FontFile2")
        || contains_pdf_name(dict, b"/FontFile3")
}

fn is_type0_with_resolved_descendant(dict: &[u8], objects: &BTreeMap<u32, &[u8]>) -> bool {
    if !has_key_with_name(dict, b"/Subtype", b"/Type0") {
        return false;
    }
    let Some(pos) = find_subslice(dict, b"/DescendantFonts", 0) else {
        return false;
    };
    let i0 = skip_ws_ascii(dict, pos + b"/DescendantFonts".len());
    if dict.get(i0) != Some(&b'[') {
        return false;
    }
    parse_indirect_ref_after(&dict[i0 + 1..]).is_some_and(|n| objects.contains_key(&n))
}

fn check_font_object(
    dict: &[u8],
    objects: &BTreeMap<u32, &[u8]>,
    descriptor_cache: &mut BTreeMap<u32, bool>,
) -> Option<bool> {
    if !has_key_with_name(dict, b"/Type", b"/Font")
        || has_key_with_name(dict, b"/Subtype", b"/Type3")
    {
        return None;
    }
    if is_type0_with_resolved_descendant(dict, objects) {
        return None;
    }
    if let Some(pos) = find_subslice(dict, b"/FontDescriptor", 0) {
        let rest = &dict[pos + b"/FontDescriptor".len()..];
        if let Some(desc_num) = parse_indirect_ref_after(rest) {
            let embedded = descriptor_cache.entry(desc_num).or_insert_with(|| {
                objects
                    .get(&desc_num)
                    .is_some_and(|dict| has_embedded_font_stream(dict))
            });
            return Some(*embedded);
        }
        let i0 = skip_ws_ascii(rest, 0);
        if rest.get(i0..i0 + 2) == Some(b"<<") {
            let end = find_subslice(rest, b">>", i0).map_or(rest.len(), |p| p + 2);
            return Some(has_embedded_font_stream(&rest[i0..end]));
        }
    }
    // Standard or non-embedded font without /FontDescriptor (e.g. bare /Helvetica) (#418).
    Some(false)
}

pub(super) fn check_font_embedding(
    pdf: &[u8],
    issues: &mut Vec<ComplianceIssue>,
) -> (usize, usize) {
    let objects = parse_object_dict_map(pdf);
    let mut descriptor_cache = BTreeMap::new();
    let mut total = 0;
    let mut embedded = 0;

    for dict in objects.values() {
        if let Some(is_embedded) = check_font_object(dict, &objects, &mut descriptor_cache) {
            total += 1;
            if is_embedded {
                embedded += 1;
            }
        }
    }

    for (&obj_num, dict) in &objects {
        if descriptor_cache.contains_key(&obj_num)
            || !has_key_with_name(dict, b"/Type", b"/FontDescriptor")
        {
            continue;
        }
        total += 1;
        if has_embedded_font_stream(dict) {
            embedded += 1;
        }
    }

    if total > embedded {
        let missing = total - embedded;
        issues.push(ComplianceIssue {
            profile: ComplianceProfile::PdfA,
            severity: ComplianceSeverity::Error,
            code: "PDFA_UNEMBEDDED_FONT".to_string(),
            message: format!(
                "{missing} of {total} font(s) lack embedded font streams (/FontFile*)"
            ),
        });
    }
    (total, embedded)
}
