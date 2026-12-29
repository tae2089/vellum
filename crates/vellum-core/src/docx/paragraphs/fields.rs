//! Complex fields of a paragraph: links, page numbers and legacy form fields (#1702, #2629, #2743).

use std::collections::HashMap;

use crate::docx::styles::{is_on_value, parse_measure, w_attr};
use crate::docx::vml_legacy::extract_ff_data_text;
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::{InvalidXmlCharPolicy, attr_value, decode_xml_entities, find_attr};

const MAX_INSTRUCTION_BYTES: usize = 4096;

#[derive(Default)]
pub(super) struct Field {
    pub instr: String,
    pub in_result: bool,
    pub href: Option<String>,
    /// Text of a form field, shown only when the field saved no result (#2634).
    pub fallback: Option<String>,
    pub fallback_size: Option<f64>,
    /// A page number: its saved result is replaced during layout.
    pub page_token: Option<String>,
    pub saved: String,
}

fn first<'a>(xml: &'a str, tag: &str) -> Option<(&'a str, &'a str)> {
    find_tag_blocks(xml, tag)
        .into_iter()
        .next()
        .map(split_block)
}

impl Field {
    /// A field that begins, with the settings of a form field.
    pub fn begin(body: &str) -> Self {
        let Some((_, data)) = first(body, "ffData") else {
            return Self::default();
        };
        let text = extract_ff_data_text(data).or_else(|| {
            let (attrs, _) = first(first(data, "textInput")?.1, "default")?;
            attr_value(attrs, "w:val")
        });
        let size = first(data, "checkBox").and_then(|(_, body)| {
            parse_measure(w_attr(first(body, "size")?.0, "val")?, 2.0).map(|v| v / 2.0)
        });
        Self {
            fallback: text.filter(|t| !t.is_empty()),
            fallback_size: size,
            ..Self::default()
        }
    }

    /// A page number without a field around it.
    pub fn page() -> Self {
        Self {
            instr: "PAGE".to_string(),
            ..Self::default()
        }
    }

    pub fn add_instruction(&mut self, raw: &str) {
        if !self.in_result && self.instr.len() < MAX_INSTRUCTION_BYTES {
            self.instr
                .push_str(&decode_xml_entities(raw, InvalidXmlCharPolicy::Strip));
        }
    }

    pub fn separate(&mut self) {
        self.in_result = true;
        self.page_token = page_field_token(&self.instr);
        self.href = hyperlink_target(&self.instr);
    }
}

/// The quoted text or the word at the start of `rest`.
fn argument(rest: &str) -> Option<&str> {
    let rest = rest.trim_start();
    let value = match rest.strip_prefix('"') {
        Some(quoted) => quoted.split_once('"')?.0,
        None => rest
            .split(|c: char| c.is_whitespace() || c == '\\')
            .next()?,
    };
    (!value.is_empty()).then_some(value)
}

/// Finds a field name as a word of its own, and returns what follows it.
fn after_name<'a>(instr: &'a str, name: &str) -> Option<&'a str> {
    let upper = instr.to_ascii_uppercase();
    let at = upper.find(name)?;
    let whole = !upper[..at].ends_with(|c: char| c.is_ascii_alphanumeric());
    let rest = instr.get(at + name.len()..)?;
    (whole && rest.starts_with(char::is_whitespace)).then_some(rest)
}

/// Where a `HYPERLINK`, `REF … \h` or `PAGEREF … \h` field leads.
pub(super) fn hyperlink_target(instr: &str) -> Option<String> {
    let trimmed = instr.trim_start();
    let name = trimmed.split_whitespace().next()?;
    if name.eq_ignore_ascii_case("REF") || name.eq_ignore_ascii_case("PAGEREF") {
        let linked = trimmed
            .split_whitespace()
            .any(|word| word.eq_ignore_ascii_case("\\h"));
        return argument(&trimmed[name.len()..])
            .filter(|_| linked)
            .map(|bookmark| format!("#{bookmark}"));
    }
    let rest = after_name(instr, "HYPERLINK")?.trim_start();
    if let Some(anchor) = rest
        .strip_prefix("\\l")
        .or_else(|| rest.strip_prefix("\\L"))
    {
        return argument(anchor).map(|name| format!("#{name}"));
    }
    rest.starts_with('"')
        .then(|| argument(rest).map(str::to_string))?
}

/// Where a `w:hyperlink` leads: a part of its target, or a bookmark of this document.
pub(super) fn link_target(attrs: &str, rels: &HashMap<String, SheetRel>) -> Option<String> {
    let anchor = attr_value(attrs, "w:anchor").map(|a| a.trim_start_matches('#').to_string());
    let anchor = anchor.filter(|a| !a.is_empty());
    let Some(id) = find_attr(attrs, "r:id").filter(|id| !id.is_empty()) else {
        return anchor.map(|a| format!("#{a}"));
    };
    let target = &rels.get(id)?.target;
    let target = target.strip_prefix("word/").unwrap_or(target);
    Some(match anchor {
        Some(a) => format!("{}#{a}", target.split('#').next().unwrap_or("")),
        None => target.to_string(),
    })
}

/// The `\*` switch that changes how a page number is written (#2992).
fn switch_format(instr: &str) -> Option<String> {
    instr.split("\\*").skip(1).find_map(|rest| {
        let rest = rest.trim_start();
        let len = rest
            .find(|c: char| !c.is_ascii_alphanumeric())
            .unwrap_or(rest.len());
        let name = &rest[..len];
        // The capitalisation of `roman` and `alphabetic` picks the letter case.
        let case = if name.starts_with(|c: char| c.is_ascii_uppercase()) {
            "upper"
        } else {
            "lower"
        };
        let lower = name.to_ascii_lowercase();
        let format = match lower.as_str() {
            "roman" => return Some(format!("{case}Roman")),
            "alphabetic" => return Some(format!("{case}Letter")),
            "arabic" => "decimal",
            "arabicdash" => "numberInDash",
            "circlenum" => "decimalEnclosedCircle",
            "dbchar" | "dbnum3" => "decimalFullWidth",
            "ganada" | "chosung" | "ordinal" | "cardtext" | "ordtext" | "hex" | "dbnum1"
            | "dbnum2" => &lower,
            _ => return None,
        };
        Some(format.to_string())
    })
}

fn field_name(instr: &str) -> &str {
    let word = instr.split_whitespace().next().unwrap_or("");
    word.split('\\').next().unwrap_or("")
}

/// The token of a `PAGE` or `NUMPAGES` field; other fields keep their saved result.
pub(super) fn page_field_token(instr: &str) -> Option<String> {
    let name = field_name(instr).to_ascii_uppercase();
    if name != "PAGE" && name != "NUMPAGES" {
        return None;
    }
    let format = switch_format(instr).map_or_else(String::new, |f| format!(":{f}"));
    Some(format!("\u{E000}{name}{format}\u{E001}"))
}

/// Fields whose instruction is what the reader sees (#2709).
pub(super) fn shows_instruction(instr: &str) -> bool {
    let name = field_name(instr);
    name.eq_ignore_ascii_case("EQ") || name.eq_ignore_ascii_case("MACROBUTTON")
}

/// `w:customMarkFollows` of a note reference.
pub(super) fn has_custom_mark(attrs: &str) -> bool {
    w_attr(attrs, "customMarkFollows").is_some_and(is_on_value)
}
