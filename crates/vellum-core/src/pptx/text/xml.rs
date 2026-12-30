//! Small XML helpers: direct children by local name, and text with entities and CDATA.

use crate::pptx::theme::split_block;
use crate::xml_entities::{InvalidXmlCharPolicy, decode_xml_entities};
use crate::xml_stream::find_attr;

const MAX_DEPTH: usize = 256;

/// End of the tag that starts at `start`, skipping `>` inside quoted attributes.
fn tag_end(xml: &str, start: usize) -> Option<usize> {
    let mut quote = None;
    for (i, b) in xml.bytes().enumerate().skip(start) {
        match (quote, b) {
            (None, b'"' | b'\'') => quote = Some(b),
            (Some(q), b) if q == b => quote = None,
            (None, b'>') => return Some(i),
            _ => {}
        }
    }
    None
}

/// Where a comment, CDATA section or declaration that starts at `at` ends.
fn skip_special(xml: &str, at: usize) -> Option<usize> {
    let rest = &xml[at..];
    let close = if rest.starts_with("<!--") {
        "-->"
    } else if rest.starts_with("<![CDATA[") {
        "]]>"
    } else if rest.starts_with("<?") || rest.starts_with("<!") {
        ">"
    } else {
        return None;
    };
    Some(rest.find(close).map_or(xml.len(), |i| at + i + close.len()))
}

fn local_of(head: &str) -> &str {
    let name = head
        .split(|c: char| c.is_ascii_whitespace() || c == '/')
        .next()
        .unwrap_or("");
    name.rsplit(':').next().unwrap_or(name)
}

/// The direct child elements of `xml` as `(local name, whole element)`.
pub(crate) fn children(xml: &str) -> Vec<(&str, &str)> {
    let mut out = Vec::new();
    let (mut cursor, mut depth, mut start, mut name) = (0usize, 0usize, 0usize, "");
    while let Some(rel) = xml.get(cursor..).and_then(|s| s.find('<')) {
        let at = cursor + rel;
        if let Some(end) = skip_special(xml, at) {
            cursor = end;
            continue;
        }
        let Some(gt) = tag_end(xml, at) else { break };
        cursor = gt + 1;
        let head = &xml[at + 1..gt];
        if head.starts_with('/') {
            depth = depth.saturating_sub(1);
            if depth == 0 && !name.is_empty() {
                out.push((name, &xml[start..=gt]));
                name = "";
            }
        } else if head.ends_with('/') {
            if depth == 0 {
                out.push((local_of(head), &xml[at..=gt]));
            }
        } else if depth < MAX_DEPTH {
            if depth == 0 {
                (start, name) = (at, local_of(head));
            }
            depth += 1;
        }
    }
    out
}

/// The first direct child named `name`.
pub(crate) fn child<'a>(xml: &'a str, name: &str) -> Option<&'a str> {
    children(xml)
        .into_iter()
        .find(|(n, _)| *n == name)
        .map(|(_, block)| block)
}

pub(crate) fn attrs(block: &str) -> &str {
    split_block(block).0
}

pub(crate) fn body(block: &str) -> &str {
    split_block(block).1
}

/// An attribute with its entities resolved.
pub(crate) fn attr(block: &str, name: &str) -> Option<String> {
    find_attr(attrs(block), name).map(decode)
}

/// `xsd:boolean`: anything else leaves the value inherited.
pub(crate) fn flag(value: Option<&str>) -> Option<bool> {
    match value {
        Some("1" | "true") => Some(true),
        Some("0" | "false") => Some(false),
        _ => None,
    }
}

/// Character data and attribute values with their entities resolved.
pub(crate) fn decode(raw: &str) -> String {
    decode_xml_entities(raw, InvalidXmlCharPolicy::KeepLiteral)
}

/// Whether every namespace a `mc:Choice` requires is one slide text is read with.
pub(super) fn supported_choice(choice: &str) -> bool {
    const KNOWN_URIS: [&str; 5] = [
        "http://schemas.openxmlformats.org/drawingml/2006/main",
        "http://schemas.openxmlformats.org/officeDocument/2006/math",
        "http://schemas.openxmlformats.org/presentationml/2006/main",
        "http://schemas.openxmlformats.org/drawingml/2006/picture",
        "http://schemas.microsoft.com/office/drawing/2010/main",
    ];
    let head = attrs(choice);
    attr(choice, "Requires").is_none_or(|required| {
        required.split_whitespace().all(|prefix| {
            if let Some(uri) = find_attr(head, &format!("xmlns:{prefix}")) {
                return KNOWN_URIS.contains(&uri);
            }
            ["a", "m", "p", "pic", "a14"].contains(&prefix)
        })
    })
}
