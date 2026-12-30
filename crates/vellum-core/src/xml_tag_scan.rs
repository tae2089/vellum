//! Quote-, comment-, and CDATA-aware XML tag boundary and direct-child scanners.

use crate::xml_stream::local_name;

/// Returns the byte offset immediately after the closing `>` of the tag starting at `start`,
/// ignoring `>` characters inside single- or double-quoted attribute values.
#[must_use]
pub(crate) fn find_xml_tag_end(xml: &str, start: usize) -> Option<usize> {
    let bytes = xml.as_bytes();
    let mut i = start;
    let mut quote: u8 = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if quote != 0 {
            if b == quote {
                quote = 0;
            }
        } else if b == b'"' || b == b'\'' {
            quote = b;
        } else if b == b'>' {
            return Some(i);
        }
        i += 1;
    }
    None
}

/// If `start` begins an XML comment, CDATA section, processing instruction, or declaration,
/// returns the byte offset immediately after its closing delimiter.
#[must_use]
pub(crate) fn skip_xml_non_element(xml: &str, start: usize) -> Option<usize> {
    let rest = &xml[start..];
    if rest.starts_with("<!--") {
        return Some(rest.find("-->").map_or(xml.len(), |i| start + i + 3));
    }
    if rest.starts_with("<![CDATA[") {
        return Some(rest.find("]]>").map_or(xml.len(), |i| start + i + 3));
    }
    if rest.starts_with("<?") {
        return Some(rest.find("?>").map_or(xml.len(), |i| start + i + 2));
    }
    if rest.starts_with("<!") {
        return Some(find_xml_tag_end(xml, start).map_or(xml.len(), |g| g + 1));
    }
    None
}

/// Scans direct child elements of an XML fragment, returning `(full_name, local_name, slice)`.
/// Correctly skips comments, CDATA sections, PIs, and `>` inside quoted attribute values.
#[must_use]
pub(crate) fn direct_xml_children(xml: &str) -> Vec<(&str, &str, &str)> {
    let mut out = Vec::new();
    let mut cursor = 0usize;
    while let Some(rel) = xml[cursor..].find('<') {
        let start = cursor + rel;
        if let Some(after) = skip_xml_non_element(xml, start) {
            cursor = after;
            continue;
        }
        if xml[start..].starts_with("</") {
            cursor = find_xml_tag_end(xml, start).map_or(xml.len(), |g| g + 1);
            continue;
        }
        let Some(gt) = find_xml_tag_end(xml, start) else {
            break;
        };
        let head = &xml[start + 1..gt];
        let full = head
            .split(|c: char| c.is_ascii_whitespace() || c == '/')
            .next()
            .unwrap_or("");
        if full.is_empty() {
            cursor = gt + 1;
            continue;
        }
        let local = local_name(full);
        if head.trim_end().ends_with('/') {
            out.push((full, local, &xml[start..=gt]));
            cursor = gt + 1;
            continue;
        }
        let mut depth = 1usize;
        let mut scan = gt + 1;
        let mut end = xml.len();
        while depth > 0 {
            let Some(r) = xml[scan..].find('<') else {
                break;
            };
            let pos = scan + r;
            if let Some(after) = skip_xml_non_element(xml, pos) {
                scan = after;
                continue;
            }
            let Some(tag_gt) = find_xml_tag_end(xml, pos) else {
                break;
            };
            let inner = &xml[pos + 1..tag_gt];
            if let Some(close_name) = inner.strip_prefix('/') {
                let close_trimmed = close_name.trim();
                if close_trimmed == full {
                    depth -= 1;
                    if depth == 0 {
                        end = tag_gt + 1;
                        break;
                    }
                }
            } else {
                let open_name = inner
                    .split(|c: char| c.is_ascii_whitespace() || c == '/')
                    .next()
                    .unwrap_or("");
                if open_name == full && !inner.trim_end().ends_with('/') {
                    depth += 1;
                }
            }
            scan = tag_gt + 1;
        }
        out.push((full, local, &xml[start..end]));
        cursor = end;
    }
    out
}

/// Returns `true` if `xml` contains a start or self-closing element whose local name matches `target`,
/// skipping comments, CDATA sections, and processing instructions.
#[must_use]
pub(crate) fn xml_has_local_tag(xml: &str, target: &str) -> bool {
    let mut cursor = 0usize;
    while let Some(rel) = xml[cursor..].find('<') {
        let start = cursor + rel;
        if let Some(after) = skip_xml_non_element(xml, start) {
            cursor = after;
            continue;
        }
        let Some(gt) = find_xml_tag_end(xml, start) else {
            break;
        };
        let inner = &xml[start + 1..gt];
        if !inner.starts_with('/') {
            let full = inner
                .split(|c: char| c.is_ascii_whitespace() || c == '/')
                .next()
                .unwrap_or("");
            if local_name(full) == target {
                return true;
            }
        }
        cursor = gt + 1;
    }
    false
}
