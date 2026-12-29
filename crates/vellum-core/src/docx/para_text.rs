//! DOCX revision/AlternateContent stripping and ordered `<w:r>` text extraction (#1175, #1569).

use std::borrow::Cow;

use crate::docx::styles::{strip_tag_block, w_attr};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::decode_entities_bounded;

/// Replaces `<mc:AlternateContent>...</mc:AlternateContent>` with its `<mc:Choice>` body
/// (or `<mc:Fallback>` when no Choice exists).
#[must_use]
pub fn strip_alternate_content(xml: &str) -> Cow<'_, str> {
    if !xml.contains("AlternateContent") {
        return Cow::Borrowed(xml);
    }
    let mut out = String::with_capacity(xml.len());
    let mut rest = xml;
    while let Some(pos) = rest.find("<mc:AlternateContent") {
        out.push_str(&rest[..pos]);
        let after = &rest[pos..];
        let Some(end_rel) = after.find("</mc:AlternateContent>") else {
            out.push_str(after);
            return Cow::Owned(out);
        };
        let block = &after[..end_rel + "</mc:AlternateContent>".len()];
        let picked = find_tag_blocks(block, "Choice")
            .into_iter()
            .next()
            .or_else(|| find_tag_blocks(block, "Fallback").into_iter().next())
            .map_or("", |b| split_block(b).1);
        out.push_str(picked);
        rest = &after[end_rel + "</mc:AlternateContent>".len()..];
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

pub(crate) fn direct_inline_children(xml: &str) -> Vec<(&'static str, &str)> {
    let mut out = Vec::new();
    let mut cursor = 0usize;
    while cursor < xml.len() {
        let Some(rel) = xml[cursor..].find('<') else {
            break;
        };
        let start = cursor + rel;
        if xml[start..].starts_with("</") || xml[start..].starts_with("<?") {
            cursor = xml[start..].find('>').map_or(xml.len(), |g| start + g + 1);
            continue;
        }
        if xml[start..].starts_with("<!--") {
            cursor = xml[start..]
                .find("-->")
                .map_or(xml.len(), |g| start + g + 3);
            continue;
        }
        let Some(gt) = xml[start..].find('>') else {
            break;
        };
        let head = &xml[start + 1..start + gt];
        let full = head
            .split(|c: char| c.is_ascii_whitespace() || c == '/')
            .next()
            .unwrap_or("");
        let local = full.rsplit(':').next().unwrap_or(full);
        let kind = match local {
            "r" => Some("r"),
            "br" => Some("br"),
            "tab" => Some("tab"),
            "fld" => Some("fld"),
            "fldSimple" => Some("fldSimple"),
            "subDoc" => Some("subDoc"),
            "f" => Some("f"),
            "AlternateContent" => Some("AlternateContent"),
            "bdo" => Some("bdo"),
            "hyperlink" => Some("hyperlink"),
            "bookmarkStart" => Some("bookmarkStart"),
            "ins" => Some("ins"),
            "moveTo" => Some("moveTo"),
            "oMath" => Some("oMath"),
            "ruby" => Some("ruby"),
            _ => None,
        };
        if head.ends_with('/') {
            if let Some(k) = kind {
                out.push((k, &xml[start..=start + gt]));
            }
            cursor = start + gt + 1;
            continue;
        }
        let open_pat = format!("<{full}");
        let close_pat = format!("</{full}>");
        let mut depth = 1usize;
        let mut scan = start + gt + 1;
        let mut end = xml.len();
        while depth > 0 && scan < xml.len() {
            let next_o = xml[scan..].find(&open_pat).map(|i| scan + i);
            let next_c = xml[scan..].find(&close_pat).map(|i| scan + i);
            match (next_o, next_c) {
                (Some(o), Some(c)) if o < c => {
                    let after = xml.as_bytes().get(o + open_pat.len()).copied();
                    if matches!(after, Some(b' ' | b'\t' | b'\r' | b'\n' | b'>' | b'/')) {
                        let o_gt = xml[o..].find('>').map_or(xml.len(), |g| o + g);
                        if !xml[o..o_gt].ends_with('/') {
                            depth += 1;
                        }
                        scan = o_gt + 1;
                    } else {
                        scan = o + open_pat.len();
                    }
                }
                (_, Some(c)) => {
                    depth -= 1;
                    if depth == 0 {
                        end = c + close_pat.len();
                        break;
                    }
                    scan = c + close_pat.len();
                }
                _ => break,
            }
        }
        if let Some(k) = kind {
            out.push((k, &xml[start..end]));
        }
        cursor = end;
    }
    out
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
    FootnoteRef { id: String, custom: bool },
    EndnoteRef { id: String, custom: bool },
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
            "footnoteReference" | "endnoteReference" => {
                if let Some(id) = w_attr(head, "id") {
                    flush(&mut text, &mut segs);
                    let custom = matches!(w_attr(head, "customMarkFollows"), Some("1" | "true"));
                    segs.push(if local == "footnoteReference" {
                        RunSeg::FootnoteRef {
                            id: id.to_string(),
                            custom,
                        }
                    } else {
                        RunSeg::EndnoteRef {
                            id: id.to_string(),
                            custom,
                        }
                    });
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
