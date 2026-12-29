//! DOCX legacy symbol decoding (`w:sym`), form fields (`w:ffData`), complex `HYPERLINK` fields,
//! and `w:altChunk` HTML/text expansion (#1468, #1702, #1704).

use std::borrow::Cow;
use std::collections::HashMap;

#[path = "shapes/html_chunk.rs"]
mod html_chunk;
#[path = "shapes/html_style.rs"]
mod html_style;
#[path = "shapes/html_tokens.rs"]
mod html_tokens;

use crate::docx::styles::w_attr;
use crate::docx::types::DocxParseError;
use crate::pptx::ancestors::find_entry;
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xlsx::zip::{ZipEntryMeta, ZipReadBudget, read_zip_entry_text};

/// Decodes a `<w:sym w:font="..." w:char="..."/>` element to a Unicode character (#1468).
#[must_use]
pub(crate) fn decode_w_sym(attrs: &str) -> Option<char> {
    let hex = w_attr(attrs, "char")?.trim();
    let code = u32::from_str_radix(hex, 16).ok()?;
    let font = w_attr(attrs, "font").unwrap_or("").to_ascii_lowercase();
    if font.contains("wingding") || (0xF000..=0xF0FF).contains(&code) {
        let low = code & 0xFF;
        let mapped = match low {
            0xFC | 0xFE => '✓',
            0xFB | 0xFD => '✗',
            0xA7 | 0x6E => '■',
            0xA8 => '□',
            0x6C => '●',
            0x9F | 0xA1 => '•',
            0xE0 => '→',
            0xDF => '←',
            0xE1 => '↑',
            0xE2 => '↓',
            0x2A => '✉',
            _ => return char::from_u32(low).filter(|c| !c.is_control()),
        };
        return Some(mapped);
    }
    char::from_u32(code)
}

/// Parses a complex field `HYPERLINK` instruction (`HYPERLINK "url"` or `HYPERLINK \l "anchor"`).
#[must_use]
pub(crate) fn parse_hyperlink_instr(instr: &str) -> Option<String> {
    let trimmed = instr.trim();
    let rest = trimmed
        .strip_prefix("HYPERLINK")
        .or_else(|| trimmed.strip_prefix("hyperlink"))?;
    let rest = rest.trim();
    if let Some(after_l) = rest.strip_prefix("\\l") {
        let anchor = extract_quoted_or_token(after_l.trim())?;
        return Some(format!("#{anchor}"));
    }
    extract_quoted_or_token(rest)
}

fn extract_quoted_or_token(s: &str) -> Option<String> {
    if let Some(after_q) = s.strip_prefix('"') {
        let end = after_q.find('"')?;
        let val = &after_q[..end];
        return (!val.is_empty()).then(|| val.to_string());
    }
    let tok = s.split_whitespace().next()?;
    (!tok.is_empty()).then(|| tok.to_string())
}

/// Extracts display value for legacy `FORMCHECKBOX` or `FORMDROPDOWN` from `<w:ffData>` (#1702).
#[must_use]
pub(crate) fn extract_ff_data_text(ff_data_body: &str) -> Option<String> {
    if let Some(cb) = find_tag_blocks(ff_data_body, "checkBox").into_iter().next() {
        let cb_body = split_block(cb).1;
        let checked = find_tag_blocks(cb_body, "checked")
            .into_iter()
            .next()
            .or_else(|| find_tag_blocks(cb_body, "default").into_iter().next())
            .is_some_and(|b| !matches!(w_attr(split_block(b).0, "val"), Some("0" | "false")));
        return Some(if checked { "☑" } else { "☐" }.to_string());
    }
    if let Some(dd) = find_tag_blocks(ff_data_body, "ddList").into_iter().next() {
        let dd_body = split_block(dd).1;
        let idx = find_tag_blocks(dd_body, "result")
            .into_iter()
            .next()
            .and_then(|b| w_attr(split_block(b).0, "val")?.parse::<usize>().ok())
            .unwrap_or(0);
        let entries: Vec<&str> = find_tag_blocks(dd_body, "listEntry")
            .into_iter()
            .filter_map(|e| w_attr(split_block(e).0, "val"))
            .collect();
        if let Some(val) = entries.get(idx).or_else(|| entries.first()) {
            return Some((*val).to_string());
        }
    }
    None
}

/// Expand the entire body before normal paragraph, table and section parsing, so an imported
/// chunk goes through the same formatting, ordering and limits as native document blocks.
pub(crate) fn expand_alt_chunks_xml<'a>(
    body: &'a str,
    rels: &HashMap<String, SheetRel>,
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    budget: &mut ZipReadBudget,
    warnings: &mut Vec<String>,
) -> Result<Cow<'a, str>, DocxParseError> {
    let chunks = find_tag_blocks(body, "altChunk");
    if chunks.is_empty() {
        return Ok(Cow::Borrowed(body));
    }
    let too_large =
        || DocxParseError::document_open_failed("DOCX altChunk exceeds its expansion limit.");
    let mut out = String::new();
    let mut cursor = 0;
    let mut generated: usize = 0;
    for chunk in chunks {
        let offset = chunk.as_ptr().addr() - body.as_ptr().addr();
        out.push_str(&body[cursor..offset]);
        cursor = offset + chunk.len();
        let id = w_attr(split_block(chunk).0, "id").unwrap_or("");
        let rel = rels.get(id);
        let target = rel.map_or("", |rel| rel.target.as_str());
        let name = target.trim_start_matches('/');
        let lower = name.to_ascii_lowercase();
        let extension = std::path::Path::new(&lower)
            .extension()
            .and_then(std::ffi::OsStr::to_str);
        let html = matches!(extension, Some("html" | "htm" | "xhtml"));
        let text = extension == Some("txt");
        let entry = rel
            .filter(|r| !r.is_external && (html || text))
            .and_then(|_| {
                // Legacy packages sometimes put a chunk at the root instead of next to document.xml.
                find_entry(entries, name).or_else(|| {
                    name.strip_prefix("word/")
                        .and_then(|root| find_entry(entries, root))
                })
            });
        let Some(entry) = entry else {
            let label = if !target.is_empty() {
                target
            } else if !id.is_empty() {
                id
            } else {
                "unknown"
            };
            warnings.push(format!("Unsupported DOCX altChunk ({label}) omitted."));
            continue;
        };
        let raw = read_zip_entry_text(bytes, entry, budget)
            .map_err(|e| DocxParseError::document_open_failed(e.message))?;
        let xml = if html {
            html_chunk::html_chunk_to_word(&raw)
        } else {
            html_chunk::text_chunk_to_word(&raw)
        };
        let xml = xml.ok_or_else(too_large)?;
        generated = generated.saturating_add(xml.len());
        if generated > html_chunk::MAX_EXPANDED {
            return Err(too_large());
        }
        out.push_str(&xml);
    }
    out.push_str(&body[cursor..]);
    Ok(Cow::Owned(out))
}
