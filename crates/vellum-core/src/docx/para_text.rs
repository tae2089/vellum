//! DOCX revision/AlternateContent stripping and ordered `<w:r>` text extraction (#1175, #1569).

use std::borrow::Cow;

use crate::docx::styles::{strip_tag_block, w_attr};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::{decode_entities_bounded, find_attr};

/// Prefixes of the drawings this parser reads; a choice that needs another one is skipped.
const UNDERSTOOD: [&str; 7] = ["a", "m", "pic", "w", "wp", "wpg", "wps"];

/// Replaces each `mc:AlternateContent` with its first choice this parser understands, else with
/// its fallback, also inside nested alternatives.
#[must_use]
pub fn strip_alternate_content(xml: &str) -> Cow<'_, str> {
    if !xml.contains("AlternateContent") {
        return Cow::Borrowed(xml);
    }
    let mut out = String::with_capacity(xml.len());
    let mut rest = xml;
    for block in find_tag_blocks(xml, "AlternateContent") {
        let at = block.as_ptr() as usize - rest.as_ptr() as usize;
        out.push_str(&rest[..at]);
        rest = &rest[at + block.len()..];
        let body = split_block(block).1;
        let choices = find_tag_blocks(body, "Choice").into_iter().map(split_block);
        let known = choices.into_iter().find(|(attrs, _)| {
            let needs = find_attr(attrs, "Requires").unwrap_or("");
            needs.split_whitespace().all(|p| UNDERSTOOD.contains(&p))
        });
        let picked = known.or_else(|| {
            // The last one is this element's own; earlier ones may sit inside a skipped choice.
            let fallbacks = find_tag_blocks(body, "Fallback");
            fallbacks.into_iter().next_back().map(split_block)
        });
        out.push_str(&strip_alternate_content(picked.map_or("", |b| b.1)));
    }
    out.push_str(rest);
    Cow::Owned(out)
}

/// Removes `<w:del>...</w:del>` and `<w:moveFrom>...</w:moveFrom>` deleted revision blocks.
#[must_use]
pub fn strip_deleted_revisions(xml: &str) -> Cow<'_, str> {
    let a = strip_tag_block(xml, "del");
    let b = strip_tag_block(&a, "moveFrom");
    match b {
        Cow::Borrowed(_) => a,
        Cow::Owned(s) => Cow::Owned(s),
    }
}

fn decode_text_with_cdata(raw: &str, budget: &mut usize) -> String {
    if !raw.contains("<![CDATA[") {
        return decode_entities_bounded(raw, budget).unwrap_or_else(|_| raw.to_string());
    }
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(pos) = rest.find("<![CDATA[") {
        let before = &rest[..pos];
        out.push_str(
            &decode_entities_bounded(before, budget).unwrap_or_else(|_| before.to_string()),
        );
        let after = &rest[pos + 9..];
        let Some(end) = after.find("]]>") else {
            out.push_str(after);
            return out;
        };
        out.push_str(&after[..end]);
        rest = &after[end + 3..];
    }
    out.push_str(&decode_entities_bounded(rest, budget).unwrap_or_else(|_| rest.to_string()));
    out
}

pub(crate) enum RunSeg {
    Text(String),
    PageBreak,
}

/// Extracts `<w:r>` child text and inline page breaks in document order.
pub(crate) fn extract_run_segments(r_body: &str, budget: &mut usize) -> Vec<RunSeg> {
    let mut segs = Vec::new();
    let mut text = String::new();
    let flush = |text: &mut String, segs: &mut Vec<RunSeg>| {
        if !text.is_empty() {
            segs.push(RunSeg::Text(std::mem::take(text)));
        }
    };
    let mut cursor = 0usize;
    while let Some(rel) = r_body[cursor..].find('<') {
        let start = cursor + rel;
        if r_body[start..].starts_with("</") || r_body[start..].starts_with("<?") {
            cursor = r_body[start..]
                .find('>')
                .map_or(r_body.len(), |g| start + g + 1);
            continue;
        }
        let Some(gt) = r_body[start..].find('>') else {
            break;
        };
        let head = &r_body[start + 1..start + gt];
        let full = head
            .split(|c: char| c.is_ascii_whitespace() || c == '/')
            .next()
            .unwrap_or("");
        let local = full.rsplit(':').next().unwrap_or(full);
        let self_close = head.ends_with('/');
        match local {
            "tab" | "ptab" => {
                text.push('\t');
                cursor = start + gt + 1;
            }
            "sym" => {
                if let Some(ch) = crate::docx::vml_legacy::decode_w_sym(head) {
                    text.push(ch);
                }
                cursor = start + gt + 1;
            }
            "cr" => {
                text.push('\n');
                cursor = start + gt + 1;
            }
            "noBreakHyphen" => {
                text.push('-');
                cursor = start + gt + 1;
            }
            "softHyphen" => {
                text.push('\u{00ad}');
                cursor = start + gt + 1;
            }
            "br" => {
                match w_attr(head, "type") {
                    Some("page") => {
                        flush(&mut text, &mut segs);
                        segs.push(RunSeg::PageBreak);
                    }
                    Some("column") => {}
                    _ => text.push('\n'),
                }
                cursor = start + gt + 1;
            }
            "t" if !self_close => {
                let close = format!("</{full}>");
                let after = start + gt + 1;
                if let Some(end_rel) = r_body[after..].find(&close) {
                    text.push_str(&decode_text_with_cdata(
                        &r_body[after..after + end_rel],
                        budget,
                    ));
                    cursor = after + end_rel + close.len();
                } else {
                    break;
                }
            }
            _ => {
                cursor = start + gt + 1;
            }
        }
    }
    flush(&mut text, &mut segs);
    segs
}

/// Extracts `<w:r>` child text in document order (`t`, `tab`, `br`, `cr`, `noBreakHyphen`, `softHyphen`).
pub(crate) fn extract_run_text(r_body: &str, budget: &mut usize) -> String {
    let mut out = String::new();
    for seg in extract_run_segments(r_body, budget) {
        if let RunSeg::Text(s) = seg {
            out.push_str(&s);
        }
    }
    out
}
