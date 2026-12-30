//! OMML elements read into nodes.

use crate::pptx::theme::split_block;
use crate::xml_entities::{InvalidXmlCharPolicy, decode_xml_entities};
use crate::xml_stream::{attributes, decode_entities_bounded, find_attr};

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
    Run(String, usize),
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
    crate::xml_tag_scan::direct_xml_children(xml)
        .into_iter()
        .map(|(_, local, slice)| (local, slice))
        .collect()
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

/// A missing OMML toggle is off. A present toggle with no value is on.
pub(crate) fn omml_toggle_enabled(properties: &str, tag: &str) -> bool {
    let Some((_, block)) = direct_math_children(properties)
        .into_iter()
        .find(|(name, _)| *name == tag)
    else {
        return false;
    };
    let header = split_block(block).0;
    let raw = find_attr(header, "m:val").or_else(|| {
        attributes(header)
            .find(|(name, _)| *name == "val")
            .map(|(_, value)| value)
    });
    raw.is_none_or(|value| {
        let value = decode_xml_entities(value, InvalidXmlCharPolicy::Strip);
        matches!(value.to_ascii_lowercase().as_str(), "1" | "true" | "on")
    })
}

/// Whether the formula holds an element matching this qualified or local name.
pub(crate) fn has_tag(xml: &str, name: &str) -> bool {
    let target = crate::xml_stream::local_name(name);
    crate::xml_tag_scan::xml_has_local_tag(xml, target)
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
    let children = crate::xml_tag_scan::direct_xml_children(split_block(run).1);
    let property_body = |tag| {
        children
            .iter()
            .find(|(name, _, _)| *name == tag)
            .map_or("", |(_, _, full)| split_block(full).1)
    };
    let own = property_body("w:rPr");
    let math = property_body("m:rPr");
    let style =
        val(math, "sty").map(|value| decode_xml_entities(value, InvalidXmlCharPolicy::Strip));
    let style = style.as_deref();
    let upright = omml_toggle_enabled(math, "nor") || matches!(style, Some("p" | "b"));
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
    /// Word run properties indexed by the source runs in the parsed formula.
    pub(crate) runs: Vec<String>,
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
                let source = self.runs.len();
                self.runs.push(run_properties(blk));
                Node::Run(text, source)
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
                let properties = child(body, "radPr").unwrap_or("");
                let degree = (!omml_toggle_enabled(properties, "degHide"))
                    .then(|| self.some_part(body, "deg", depth))
                    .flatten();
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
                let properties = child(body, "naryPr").unwrap_or("");
                let operator = val(properties, "chr").unwrap_or("∫");
                let sub = (!omml_toggle_enabled(properties, "subHide"))
                    .then(|| self.some_part(body, "sub", depth))
                    .flatten();
                let sup = (!omml_toggle_enabled(properties, "supHide"))
                    .then(|| self.some_part(body, "sup", depth))
                    .flatten();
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
