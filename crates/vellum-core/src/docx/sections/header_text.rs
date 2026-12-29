//! The visible text of header XML: links and page fields become marks and tokens (#2590, #3408).

use std::collections::HashMap;

use crate::docx::sections::note_text::page_field_token;
use crate::docx::styles::w_attr;
use crate::docx::vml_legacy::parse_hyperlink_instr;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::{decode_entities_bounded, find_attr};

/// The longest link a field may write, in characters.
const MAX_LINK: usize = 4096;

fn open_link(url: &str) -> String {
    format!("\u{E002}{}\u{E003}", url.replace('<', "%3C"))
}

/// A relationship target, a bookmark of this document, or a bookmark of the target (#3411).
fn link_target(attrs: &str, rels: &HashMap<String, SheetRel>) -> Option<String> {
    let anchor = w_attr(attrs, "anchor").map(|a| a.strip_prefix('#').unwrap_or(a));
    let Some(id) = find_attr(attrs, "r:id") else {
        return anchor.map(|a| format!("#{a}"));
    };
    let target = &rels.get(id)?.target;
    Some(match anchor {
        Some(a) => format!("{}#{a}", target.split('#').next().unwrap_or(target)),
        None => target.clone(),
    })
}

#[derive(Default)]
struct Frame {
    instr: String,
    in_result: bool,
    token: Option<String>,
    /// The result of this `HYPERLINK` field is inside an open link mark.
    linked: bool,
}

#[derive(Default)]
struct Reader {
    out: String,
    fields: Vec<Frame>,
    /// Whether each open hyperlink wrote a mark to close.
    links: Vec<bool>,
    budget: usize,
}

impl Reader {
    fn decode(&mut self, raw: &str) -> String {
        decode_entities_bounded(raw, &mut self.budget).unwrap_or_else(|_| raw.to_string())
    }

    fn suppressed(&self) -> bool {
        self.fields
            .iter()
            .any(|f| !f.in_result || f.token.is_some())
    }

    fn field_char(&mut self, attrs: &str) {
        let kind = w_attr(attrs, "fldCharType").map(str::to_ascii_lowercase);
        match kind.as_deref() {
            Some("begin") => self.fields.push(Frame::default()),
            Some("separate") => {
                let Some(top) = self.fields.last_mut() else {
                    return;
                };
                top.in_result = true;
                top.token = page_field_token(&top.instr);
                if let Some(token) = &top.token {
                    self.out.push_str(token);
                } else if let Some(link) = field_link(&top.instr) {
                    top.linked = true;
                    self.out.push_str(&open_link(&link));
                }
            }
            Some("end") => {
                let Some(top) = self.fields.pop() else { return };
                if top.linked {
                    self.out.push_str(&open_link(""));
                }
                // A field without a saved result has no `separate` to classify it (#3408).
                // Inside another field's instruction it stays hidden.
                if !top.in_result
                    && self.fields.iter().all(|f| f.in_result)
                    && let Some(token) = page_field_token(&top.instr)
                {
                    self.out.push_str(&token);
                }
            }
            _ => {}
        }
    }

    fn simple_field(&mut self, attrs: &str, inner: &str) {
        let instr = self.decode(w_attr(attrs, "instr").unwrap_or(""));
        if let Some(token) = page_field_token(&instr) {
            // The number takes the format of the field's saved run (#3423).
            let format = inner.find('\u{E005}').and_then(|at| {
                let end = inner[at..].find('\u{E006}')?;
                (end > '\u{E005}'.len_utf8()).then(|| &inner[at..at + end + '\u{E006}'.len_utf8()])
            });
            let close = if format.is_some() {
                "\u{E005}\u{E006}"
            } else {
                ""
            };
            for part in [format.unwrap_or(""), &token, close] {
                self.out.push_str(part);
            }
            return;
        }
        let link = field_link(&instr);
        if let Some(link) = &link {
            self.out.push_str(&open_link(link));
        }
        for text in crate::xlsx::drawing_anchor::find_tag_blocks(inner, "t") {
            let body = crate::pptx::theme::split_block(text).1;
            let decoded = self.decode(body);
            self.out.push_str(&decoded);
        }
        if link.is_some() {
            self.out.push_str(&open_link(""));
        }
    }

    fn hyperlink(&mut self, attrs: &str, rels: &HashMap<String, SheetRel>) {
        let target = link_target(attrs, rels);
        if let Some(target) = &target
            && !self.suppressed()
        {
            self.out.push_str(&open_link(target));
        }
        self.links.push(target.is_some());
    }

    fn close_link(&mut self) {
        if self.links.pop() == Some(true) && !self.suppressed() {
            self.out.push_str(&open_link(""));
        }
    }
}

fn field_link(instr: &str) -> Option<String> {
    parse_hyperlink_instr(instr).map(|url| url.chars().take(MAX_LINK).collect())
}

/// The template text of a paragraph body or a fragment.
pub(crate) fn fragment_text(xml: &str, rels: &HashMap<String, SheetRel>) -> String {
    let mut reader = Reader::default();
    let mut rest = xml;
    while let Some(open) = rest.find('<') {
        rest = &rest[open..];
        let Some(end) = rest.find('>') else { break };
        let tag = &rest[1..end];
        rest = &rest[end + 1..];
        let empty = tag.ends_with('/');
        let closing = tag.starts_with('/');
        let name = tag
            .split(|c: char| c.is_ascii_whitespace() || c == '/')
            .find(|part| !part.is_empty())
            .unwrap_or("");
        let attrs = tag[tag.find(name).map_or(0, |i| i + name.len())..].trim_end_matches('/');
        let mut whole = || {
            if empty {
                return "";
            }
            let close = format!("</{name}>");
            let found = rest.find(&close);
            let body = &rest[..found.unwrap_or(rest.len())];
            rest = found.map_or("", |i| &rest[i + close.len()..]);
            body
        };
        match (closing, name) {
            // Tab stop definitions in `w:pPr` are not tabs in the text.
            (false, "w:pPr") => {
                whole();
            }
            (false, "w:fldChar") => reader.field_char(attrs),
            (false, "w:instrText") => {
                let body = whole();
                let decoded = reader.decode(body);
                if let Some(top) = reader.fields.last_mut()
                    && !top.in_result
                {
                    top.instr.push_str(&decoded);
                }
            }
            (false, "w:fldSimple") => {
                let body = whole();
                reader.simple_field(attrs, body);
            }
            (false, "w:t") => {
                let body = whole();
                if !reader.suppressed() {
                    let decoded = reader.decode(body);
                    reader.out.push_str(&decoded);
                }
            }
            (false, "w:tab" | "w:ptab") if !reader.suppressed() => reader.out.push('\t'),
            (false, "w:hyperlink") if !empty => reader.hyperlink(attrs, rels),
            (true, "w:hyperlink") => reader.close_link(),
            _ => {}
        }
    }
    let text = reader.out;
    if text.trim().is_empty() {
        String::new()
    } else {
        text.trim_matches([' ', '\r', '\n']).to_string()
    }
}
