//! OMML elements read into nodes.

use crate::pptx::theme::split_block;
use crate::xml_stream::{decode_entities_bounded, find_attr};

/// Nesting beyond this is not read.
const MAX_DEPTH: usize = 64;
/// The elements that stand side by side in an equation.
pub(crate) const SEQUENCE: [&str; 18] = [
    "f",
    "sSubSup",
    "sSup",
    "sSub",
    "rad",
    "d",
    "nary",
    "func",
    "m",
    "eqArr",
    "limLow",
    "limUpp",
    "groupChr",
    "borderBox",
    "acc",
    "bar",
    "sPre",
    "r",
];

#[derive(Clone)]
pub(crate) enum Node {
    Text(String),
    Frac(Vec<Node>, Vec<Node>, bool),
    /// Base, subscript and superscript.
    Script(Vec<Node>, Option<Vec<Node>>, Option<Vec<Node>>),
    Radical(Option<Vec<Node>>, Vec<Node>),
    /// Opening, closing and separating characters, and the elements between them.
    Delimiter([String; 3], Vec<Vec<Node>>),
    Nary(String, Option<Vec<Node>>, Option<Vec<Node>>, Vec<Node>),
    Func(Vec<Node>, Vec<Node>),
}

pub(crate) fn direct_math_children(xml: &str) -> Vec<(&str, &str)> {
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
        if head.ends_with('/') {
            out.push((local, &xml[start..=start + gt]));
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
        out.push((local, &xml[start..end]));
        cursor = end;
    }
    out
}

fn child<'a>(xml: &'a str, local: &str) -> Option<&'a str> {
    direct_math_children(xml)
        .into_iter()
        .find(|(k, _)| *k == local)
        .map(|(_, b)| split_block(b).1)
}

/// The `m:val` of the property `tag` in `properties`.
fn val<'a>(properties: &'a str, tag: &str) -> Option<&'a str> {
    let block = direct_math_children(properties)
        .into_iter()
        .find(|(k, _)| *k == tag)?
        .1;
    let attrs = split_block(block).0;
    find_attr(attrs, "m:val").or_else(|| find_attr(attrs, "val"))
}

/// Whether the formula holds an element of this qualified name.
pub(crate) fn has_tag(xml: &str, name: &str) -> bool {
    xml.match_indices('<').any(|(at, _)| {
        xml[at + 1..]
            .strip_prefix(name)
            .is_some_and(|rest| !rest.starts_with(|c: char| c.is_ascii_alphanumeric()))
    })
}

fn double_struck(c: char) -> char {
    let at = |base: u32, first: char| char::from_u32(base + u32::from(c) - u32::from(first));
    match c {
        'C' => Some('ℂ'),
        'H' => Some('ℍ'),
        'N' => Some('ℕ'),
        'P' => Some('ℙ'),
        'Q' => Some('ℚ'),
        'R' => Some('ℝ'),
        'Z' => Some('ℤ'),
        'A'..='Z' => at(0x1d538, 'A'),
        'a'..='z' => at(0x1d552, 'a'),
        '0'..='9' => at(0x1d7d8, '0'),
        _ => None,
    }
    .unwrap_or(c)
}

/// The `w:rPr` that shows one math run: its own, upright or bold as `m:sty`/`m:nor` say.
fn run_properties(run: &str) -> String {
    let body = split_block(run).1;
    let own = direct_math_children(body)
        .into_iter()
        .find(|(_, full)| full.starts_with("<w:rPr"))
        .map_or("", |(_, full)| split_block(full).1);
    let math = direct_math_children(body)
        .into_iter()
        .find(|(_, full)| full.starts_with("<m:rPr"))
        .map_or("", |(_, full)| split_block(full).1);
    let style = val(math, "sty");
    let upright = has_tag(math, "m:nor") || matches!(style, Some("p" | "b"));
    let italic = if upright { "" } else { "<w:i/>" };
    let bold = if matches!(style, Some("b" | "bi")) {
        "<w:b/>"
    } else {
        ""
    };
    format!("{own}{italic}{bold}")
}

pub(crate) struct Parser<'b> {
    pub(crate) budget: &'b mut usize,
    /// The text and properties of each math run, in document order.
    pub(crate) runs: Vec<(String, String)>,
}

impl Parser<'_> {
    fn text(&mut self, run: &str) -> String {
        let struck = has_tag(run, "m:scr") && run.contains("double-struck");
        let mut text = String::new();
        for (local, blk) in direct_math_children(split_block(run).1) {
            if local == "t" {
                let raw = split_block(blk).1;
                let decoded =
                    decode_entities_bounded(raw, self.budget).unwrap_or_else(|_| raw.to_string());
                text.push_str(&decoded);
            }
        }
        if struck {
            text = text.chars().map(double_struck).collect();
        }
        text
    }

    fn part(&mut self, xml: &str, local: &str, depth: usize) -> Vec<Node> {
        child(xml, local).map_or_else(Vec::new, |body| self.sequence(body, depth + 1))
    }

    /// The part, when the element has content for it.
    fn some_part(&mut self, xml: &str, local: &str, depth: usize) -> Option<Vec<Node>> {
        child(xml, local)
            .is_some_and(|body| !body.trim().is_empty())
            .then(|| self.part(xml, local, depth))
    }

    pub(crate) fn sequence(&mut self, xml: &str, depth: usize) -> Vec<Node> {
        let mut out = Vec::new();
        if depth > MAX_DEPTH {
            return out;
        }
        for (local, blk) in direct_math_children(xml) {
            if SEQUENCE.contains(&local) {
                out.extend(self.node(local, blk, depth));
            } else {
                out.extend(self.sequence(split_block(blk).1, depth + 1));
            }
        }
        out
    }

    pub(crate) fn node(&mut self, local: &str, blk: &str, depth: usize) -> Option<Node> {
        let body = split_block(blk).1;
        Some(match local {
            "r" => {
                let text = self.text(blk);
                if text.is_empty() {
                    return None;
                }
                self.runs.push((text.clone(), run_properties(blk)));
                Node::Text(text)
            }
            "f" => {
                let bar = val(child(body, "fPr").unwrap_or(""), "type") != Some("noBar");
                let num = self.part(body, "num", depth);
                Node::Frac(num, self.part(body, "den", depth), bar)
            }
            "sSup" | "sSub" | "sSubSup" => {
                let base = self.part(body, "e", depth);
                let sub = (local != "sSup").then(|| self.part(body, "sub", depth));
                let sup = (local != "sSub").then(|| self.part(body, "sup", depth));
                Node::Script(base, sub, sup)
            }
            "rad" => {
                let degree = self.some_part(body, "deg", depth);
                Node::Radical(degree, self.part(body, "e", depth))
            }
            "d" => {
                let properties = child(body, "dPr").unwrap_or("");
                let marks = [("begChr", "("), ("endChr", ")"), ("sepChr", "|")]
                    .map(|(tag, or)| val(properties, tag).unwrap_or(or).to_string());
                let elements = direct_math_children(body)
                    .into_iter()
                    .filter(|(k, _)| *k == "e")
                    .map(|(_, e)| self.sequence(split_block(e).1, depth + 1))
                    .collect();
                Node::Delimiter(marks, elements)
            }
            "nary" => {
                let operator = val(child(body, "naryPr").unwrap_or(""), "chr").unwrap_or("∫");
                let sub = self.some_part(body, "sub", depth);
                let sup = self.some_part(body, "sup", depth);
                let inner = self.part(body, "e", depth);
                Node::Nary(operator.to_string(), sub, sup, inner)
            }
            "func" => {
                let name = self.part(body, "fName", depth);
                Node::Func(name, self.part(body, "e", depth))
            }
            unsupported => {
                let mut text = String::new();
                self.all_text(body, depth, &mut text);
                let text = text.trim();
                let sep = if text.is_empty() { "" } else { ": " };
                Node::Text(format!("[unsupported math: m:{unsupported}{sep}{text}]"))
            }
        })
    }

    fn all_text(&mut self, xml: &str, depth: usize, out: &mut String) {
        for (local, blk) in direct_math_children(xml) {
            if local == "r" {
                out.push_str(&self.text(blk));
            } else if depth < MAX_DEPTH {
                self.all_text(split_block(blk).1, depth + 1, out);
            }
        }
    }
}
