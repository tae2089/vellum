//! Shared single-pass XML character-reference decoder with bounded `;` scanning (#1479).

use crate::xml_stream::XmlStreamError;

/// Maximum length in bytes between `&` and `;` inspected for an XML character reference.
/// Covers predefined entities (`&apos;`, `&quot;`), Unicode scalar refs (`&#1114111;`,
/// `&#x10FFFF;`), and zero-padded numeric references up to 11 digits.
pub const MAX_XML_ENTITY_LEN: usize = 12;

/// Maximum number of entity expansions permitted per streaming parse.
pub const MAX_XML_ENTITY_EXPANSIONS: usize = 100_000;

/// Policy for decoded numeric references whose scalar values are disallowed in XML 1.0.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InvalidXmlCharPolicy {
    /// Consume the reference and omit disallowed control/non-character values (XFDF/Office text).
    Strip,
    /// Leave disallowed references untouched as literal source text.
    KeepLiteral,
}

/// Returns true for characters allowed in XML 1.0 documents.
#[must_use]
pub fn is_valid_xml_char(ch: char) -> bool {
    matches!(
        ch,
        '\u{0009}'
            | '\u{000A}'
            | '\u{000D}'
            | '\u{0020}'..='\u{D7FF}'
            | '\u{E000}'..='\u{FFFD}'
            | '\u{10000}'..='\u{10FFFF}'
    )
}

/// Searches for the terminating `;` only within `MAX_XML_ENTITY_LEN` bytes after `&`.
/// Stops immediately on another `&` so malformed runs remain strictly O(n).
/// Returns `(semicolon_offset, bytes_scanned)`.
fn find_entity_end(tail: &str) -> (Option<usize>, usize) {
    let bytes = tail.as_bytes();
    let limit = bytes.len().min(MAX_XML_ENTITY_LEN + 1);
    for (i, &b) in bytes[..limit].iter().enumerate() {
        if b == b';' {
            let valid = (i > 0 && i <= MAX_XML_ENTITY_LEN).then_some(i);
            return (valid, i + 1);
        }
        if b == b'&' {
            return (None, i + 1);
        }
    }
    (None, limit)
}

fn decode_numeric_entity(body: &str) -> Option<char> {
    let parsed = if let Some(hex) = body.strip_prefix('x').or_else(|| body.strip_prefix('X')) {
        if hex.is_empty() || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        u32::from_str_radix(hex, 16).ok()
    } else {
        if body.is_empty() || !body.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        body.parse::<u32>().ok()
    };
    parsed.and_then(char::from_u32)
}

fn parse_entity(entity: &str) -> Option<char> {
    match entity {
        "amp" => Some('&'),
        "lt" => Some('<'),
        "gt" => Some('>'),
        "quot" => Some('"'),
        "apos" => Some('\''),
        other if other.starts_with('#') => decode_numeric_entity(&other[1..]),
        _ => None,
    }
}

/// Decodes predefined and numeric XML entities in a single pass with a bounded `;` search.
/// Unparseable sequences stay literal and are never rescanned.
/// Returns `(decoded, scanned_bytes)` so linearity tests can assert deterministic work.
pub fn decode_xml_entities_with_stats(
    raw: &str,
    mut expansions: Option<&mut usize>,
    policy: InvalidXmlCharPolicy,
) -> Result<(String, usize), XmlStreamError> {
    if !raw.contains('&') {
        return Ok((raw.to_string(), raw.len()));
    }
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    let mut scanned = 0usize;

    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        scanned += amp + 1;
        let tail = &rest[amp + 1..];
        let (semi_opt, probed) = find_entity_end(tail);
        scanned += probed;

        let Some(semi) = semi_opt else {
            out.push('&');
            rest = tail;
            continue;
        };
        let entity = &tail[..semi];
        match parse_entity(entity) {
            Some(ch) if is_valid_xml_char(ch) => {
                if let Some(budget) = expansions.as_deref_mut() {
                    *budget += 1;
                    if *budget > MAX_XML_ENTITY_EXPANSIONS {
                        return Err(XmlStreamError::EntityLimitExceeded(
                            MAX_XML_ENTITY_EXPANSIONS,
                        ));
                    }
                }
                out.push(ch);
                rest = &tail[semi + 1..];
            }
            Some(_) if policy == InvalidXmlCharPolicy::Strip => {
                rest = &tail[semi + 1..];
            }
            _ => {
                out.push('&');
                rest = tail;
            }
        }
    }
    out.push_str(rest);
    scanned += rest.len();
    Ok((out, scanned))
}

/// Single-pass XML entity decoder without an expansion budget.
#[must_use]
pub fn decode_xml_entities(raw: &str, policy: InvalidXmlCharPolicy) -> String {
    decode_xml_entities_with_stats(raw, None, policy)
        .map_or_else(|_| raw.to_string(), |(text, _)| text)
}

/// Decodes predefined and numeric XML entities with an expansion budget guard.
pub fn decode_entities_bounded(
    raw: &str,
    expansions: &mut usize,
) -> Result<String, XmlStreamError> {
    decode_xml_entities_with_stats(raw, Some(expansions), InvalidXmlCharPolicy::KeepLiteral)
        .map(|(text, _)| text)
}
