//! Supported CSS declarations and simple selectors for imported HTML fragments.

use std::collections::HashMap;

use super::html_tokens::{HtmlTag, Tokens};

#[derive(Clone, Default)]
pub(super) struct Style {
    pub color: Option<String>,
    pub fill: Option<String>,
    pub half_points: Option<f64>,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
}

#[derive(Default)]
pub(super) struct Rules<'a> {
    tags: HashMap<String, Vec<Rule<'a>>>,
    classes: HashMap<&'a str, Vec<Rule<'a>>>,
}

struct Rule<'a> {
    position: usize,
    tag: Option<String>,
    declarations: &'a str,
}

fn color(raw: &str) -> Option<String> {
    let value = raw.trim().to_ascii_lowercase();
    if let Some(hex) = value.strip_prefix('#') {
        return match hex.len() {
            3 if hex.bytes().all(|b| b.is_ascii_hexdigit()) => {
                Some(hex.bytes().flat_map(|b| [char::from(b); 2]).collect())
            }
            6 if hex.bytes().all(|b| b.is_ascii_hexdigit()) => Some(hex.to_string()),
            _ => None,
        };
    }
    if let Some(rgb) = value.strip_prefix("rgb(").and_then(|s| s.strip_suffix(')')) {
        let mut values = rgb
            .split(',')
            .map(|part| part.trim().parse::<u64>().ok().map(|v| v.min(255)));
        let (r, g, b) = (values.next()??, values.next()??, values.next()??);
        return values
            .next()
            .is_none()
            .then(|| format!("{r:02x}{g:02x}{b:02x}"));
    }
    let hex = match value.as_str() {
        "black" => "000000",
        "white" => "ffffff",
        "red" => "ff0000",
        "green" => "008000",
        "blue" => "0000ff",
        "yellow" => "ffff00",
        "gray" | "grey" => "808080",
        "orange" => "ffa500",
        "purple" => "800080",
        "navy" => "000080",
        "maroon" => "800000",
        "teal" => "008080",
        "silver" => "c0c0c0",
        _ => return None,
    };
    Some(hex.to_string())
}

fn font_size(value: &str) -> Option<f64> {
    let (len, ratio) = value
        .strip_suffix("pt")
        .map(|v| (v, 1.0))
        .or_else(|| value.strip_suffix("px").map(|v| (v, 0.75)))?;
    let len = len.trim().parse::<f64>().ok()? * ratio;
    (len > 0.0 && len <= 400.0).then_some((len * 2.0).round())
}

fn apply(style: &mut Style, declarations: &str) {
    for declaration in declarations.split(';') {
        let Some((name, value)) = declaration.split_once(':') else {
            continue;
        };
        let value = value.trim().to_ascii_lowercase();
        match name.trim().to_ascii_lowercase().as_str() {
            "color" => {
                if let Some(c) = color(&value) {
                    style.color = Some(c);
                }
            }
            "background" | "background-color" => {
                if let Some(c) = color(&value) {
                    style.fill = Some(c);
                }
            }
            "font-size" => {
                if let Some(size) = font_size(&value) {
                    style.half_points = Some(size);
                }
            }
            "font-weight" => {
                style.bold = matches!(value.as_str(), "bold" | "bolder")
                    || value.parse::<u16>().is_ok_and(|v| v >= 600);
            }
            "font-style" => style.italic = matches!(value.as_str(), "italic" | "oblique"),
            "text-decoration" => style.underline = value.contains("underline"),
            _ => {}
        }
    }
}

fn selector(raw: &str) -> Option<(Option<String>, Option<&str>)> {
    let (tag, class) = raw
        .trim()
        .split_once('.')
        .map_or((raw.trim(), None), |(tag, class)| (tag, Some(class)));
    if class.is_some_and(|c| {
        c.is_empty()
            || !c
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    }) {
        return None;
    }
    if tag.is_empty() {
        return Some((None, class)).filter(|(_, class)| class.is_some());
    }
    (tag.as_bytes()[0].is_ascii_alphabetic() && tag.bytes().all(|b| b.is_ascii_alphanumeric()))
        .then(|| (Some(tag.to_ascii_lowercase()), class))
}

fn declarations(sheet: &str) -> impl Iterator<Item = (&str, &str)> {
    let mut sheet = sheet;
    std::iter::from_fn(move || {
        loop {
            let (selectors, tail) = sheet.split_once('{')?;
            let (body, tail) = tail.split_once('}')?;
            sheet = tail;
            // A comment before a selector does not change the selector's weight.
            let selectors = selectors
                .rsplit_once("*/")
                .map_or(selectors, |(_, tail)| tail);
            if !body.contains('{') {
                return Some((selectors, body));
            }
        }
    })
}

impl<'a> Rules<'a> {
    pub(super) fn parse(html: &'a str) -> Self {
        let mut rules = Self::default();
        // Bound CSS work independently of the ZIP budget, including repeated class matches.
        for (position, (raw, body)) in Tokens::new(html)
            .flat_map(|token| token.style_sheet().into_iter().flat_map(declarations))
            .flat_map(|(selectors, body)| selectors.split(',').map(move |s| (s, body)))
            .take(512)
            .enumerate()
        {
            if let Some((tag, class)) = selector(raw) {
                if let Some(class) = class {
                    rules.classes.entry(class).or_default().push(Rule {
                        position,
                        tag,
                        declarations: body,
                    });
                } else if let Some(tag) = tag {
                    rules.tags.entry(tag).or_default().push(Rule {
                        position,
                        tag: None,
                        declarations: body,
                    });
                }
            }
        }
        rules
    }

    pub(super) fn apply(&self, tag: &HtmlTag<'_>, mut style: Style) -> Style {
        if let Some(c) = tag.attr("color").and_then(color) {
            style.color = Some(c);
        }
        if let Some(rules) = self.tags.get(&tag.name) {
            for rule in rules {
                apply(&mut style, rule.declarations);
            }
        }
        if let Some(classes) = tag.attr("class") {
            let mut matching = Vec::new();
            for class in classes.split_whitespace().take(32) {
                if let Some(rules) = self.classes.get(class) {
                    matching.extend(
                        rules
                            .iter()
                            .filter(|rule| rule.tag.as_ref().is_none_or(|name| *name == tag.name)),
                    );
                }
            }
            matching.sort_unstable_by_key(|rule| (rule.tag.is_some(), rule.position));
            matching.dedup_by_key(|rule| rule.position);
            for rule in matching {
                apply(&mut style, rule.declarations);
            }
        }
        if let Some(inline) = tag.attr("style") {
            apply(&mut style, inline);
        }
        style
    }
}
