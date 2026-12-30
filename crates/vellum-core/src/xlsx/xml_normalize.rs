//! What every Office part gets before it is parsed (#3939): CDATA sections become ordinary
//! character data, and names whose namespace has a usual prefix are written with it.

use crate::xml_stream::{
    InvalidXmlCharPolicy, XmlStreamTokenizer, XmlToken, attributes, decode_xml_entities,
};

/// Deeper parts are left as written; the parsers refuse them on their own.
const MAX_DEPTH: usize = 512;

/// The prefix readers expect for a namespace.
fn usual_prefix(uri: &str) -> Option<&'static str> {
    if let Some(rest) = uri.strip_prefix("http://schemas.microsoft.com/office/") {
        return Some(match rest {
            "word/2010/wordml" => "w14",
            "word/2012/wordml" => "w15",
            "word/2010/wordprocessingShape" => "wps",
            "word/2010/wordprocessingGroup" => "wpg",
            "word/2010/wordprocessingDrawing" => "wp14",
            "powerpoint/2010/main" => "p14",
            "drawing/2010/main" => "a14",
            "drawing/2007/8/2/chart" => "c14",
            "drawing/2012/chart" => "c15",
            "spreadsheetml/2009/9/main" => "x14",
            "spreadsheetml/2009/9/ac" => "x14ac",
            "excel/2006/main" => "xm",
            "spreadsheetml/2017/richdata" => "xlrd",
            _ => return None,
        });
    }
    let role = if let Some(rest) = uri.strip_prefix("http://schemas.openxmlformats.org/") {
        if rest == "markup-compatibility/2006" {
            return Some("mc");
        }
        rest.split_once("/2006/")?
    } else if let Some(rest) = uri.strip_prefix("http://purl.oclc.org/ooxml/") {
        rest.split_once('/')?
    } else {
        return match uri {
            "urn:schemas-microsoft-com:vml" => Some("v"),
            "urn:schemas-microsoft-com:office:office" => Some("o"),
            "urn:schemas-microsoft-com:office:excel" => Some("x"),
            _ => None,
        };
    };
    Some(match role {
        ("wordprocessingml", "main") => "w",
        ("spreadsheetml", "main") => "",
        ("presentationml", "main") => "p",
        ("drawingml", "main") => "a",
        ("drawingml", "chart") => "c",
        ("drawingml", "chartDrawing") => "cdr",
        ("drawingml", "spreadsheetDrawing") => "xdr",
        ("drawingml", "wordprocessingDrawing") => "wp",
        ("drawingml", "diagram") => "dgm",
        ("drawingml", "picture") => "pic",
        ("officeDocument", "relationships") => "r",
        ("officeDocument", "math") => "m",
        _ => return None,
    })
}

/// The prefix a namespace declaration binds (`""` for `xmlns`).
fn declared(name: &str) -> Option<&str> {
    name.strip_prefix("xmlns:")
        .or_else(|| (name == "xmlns").then_some(""))
}

fn decoded(value: &str) -> String {
    decode_xml_entities(value, InvalidXmlCharPolicy::Strip)
}

/// Whether some namespace is bound to another prefix than the usual one. Most files are not,
/// and then no part of them is read twice.
fn has_alias(xml: &str) -> bool {
    xml.match_indices("xmlns").any(|(at, _)| {
        attributes(&xml[at..]).next().is_some_and(|(name, value)| {
            declared(name).is_some_and(|prefix| {
                usual_prefix(&decoded(value)).is_some_and(|usual| usual != prefix)
            })
        })
    })
}

#[derive(Default)]
struct Scope<'a> {
    /// `(prefix, namespace)` as the part declares them, and as the output does; innermost last.
    input: Vec<(&'a str, String)>,
    output: Vec<(&'a str, String)>,
}

fn bound<'s>(bindings: &'s [(&str, String)], prefix: &str) -> Option<&'s str> {
    let found = bindings.iter().rev().find(|(p, _)| *p == prefix);
    found.map(|(_, uri)| uri.as_str())
}

impl<'a> Scope<'a> {
    /// Takes in an element's declarations; returns those the output needs besides.
    fn enter(&mut self, attrs: &'a str) -> String {
        let first = self.input.len();
        for (name, value) in attributes(attrs) {
            if let Some(prefix) = declared(name) {
                self.input.push((prefix, decoded(value)));
                self.output.push((prefix, decoded(value)));
            }
        }
        let mut extras = String::new();
        for (prefix, uri) in &self.input[first..] {
            if let Some(usual) = usual_prefix(uri)
                && usual != *prefix
                && bound(&self.output, usual).is_none()
            {
                self.output.push((usual, uri.clone()));
                if usual.is_empty() {
                    extras.extend([" xmlns=\"", uri, "\""]);
                } else {
                    extras.extend([" xmlns:", usual, "=\"", uri, "\""]);
                }
            }
        }
        extras
    }

    /// The usual name for `name`, when it differs.
    fn rename(&self, name: &str, is_attr: bool) -> Option<String> {
        let (prefix, local) = match name.split_once(':') {
            Some(("xmlns", _)) => return None,
            Some(parts) => parts,
            None if is_attr => return None,
            None => ("", name),
        };
        let uri = bound(&self.input, prefix)?;
        let usual = usual_prefix(uri)?;
        (usual != prefix && bound(&self.output, usual) == Some(uri)).then(|| {
            if usual.is_empty() {
                local.to_string()
            } else {
                [usual, ":", local].concat()
            }
        })
    }
}

/// The patches to apply, or `None` when the part is not well formed enough to rewrite.
fn patches(xml: &str, alias: bool) -> Option<Vec<(usize, usize, String)>> {
    let offset = |part: &str| part.as_ptr() as usize - xml.as_ptr() as usize;
    let mut tokens = XmlStreamTokenizer::with_max_depth(xml, MAX_DEPTH).ok()?;
    let mut scope = Scope::default();
    let mut open: Vec<(&str, usize, usize)> = Vec::new();
    let mut out = Vec::new();
    while let Some(token) = tokens.next_token().ok()? {
        match token {
            XmlToken::CData(body) => {
                let (start, end) = (offset(body), offset(body) + body.len());
                if xml[end..].starts_with("]]>") {
                    let text = body.replace('&', "&amp;").replace('<', "&lt;");
                    out.push((
                        start - "<![CDATA[".len(),
                        end + 3,
                        text.replace('>', "&gt;"),
                    ));
                }
            }
            XmlToken::StartElement {
                name,
                attrs_raw,
                self_closing,
            } if alias => {
                let marks = (scope.input.len(), scope.output.len());
                let extras = scope.enter(attrs_raw);
                let start = offset(name);
                let renamed = scope.rename(name, false);
                if renamed.is_some() || !extras.is_empty() {
                    let new = renamed.as_deref().unwrap_or(name);
                    out.push((start, start + name.len(), [new, &extras].concat()));
                }
                for (attr, _) in attributes(attrs_raw) {
                    if let Some(new) = scope.rename(attr, true) {
                        out.push((offset(attr), offset(attr) + attr.len(), new));
                    }
                }
                if self_closing {
                    scope.input.truncate(marks.0);
                    scope.output.truncate(marks.1);
                } else {
                    open.push((name, marks.0, marks.1));
                }
            }
            XmlToken::EndElement { name } if alias => {
                let (tag, input, output) = open.pop()?;
                if tag != name {
                    return None;
                }
                if let Some(new) = scope.rename(name, false) {
                    out.push((offset(name), offset(name) + name.len(), new));
                }
                scope.input.truncate(input);
                scope.output.truncate(output);
            }
            _ => {}
        }
    }
    open.is_empty().then_some(out)
}

/// A part as the parsers expect it; unchanged, and not copied, for ordinary files.
#[must_use]
pub fn normalize_office_xml(xml: String) -> String {
    let alias = has_alias(&xml) && !xml.contains("<!DOCTYPE");
    if !alias && !xml.contains("<![CDATA[") {
        return xml;
    }
    let Some(patches) = patches(&xml, alias) else {
        return xml;
    };
    let mut out = String::with_capacity(xml.len());
    let mut done = 0;
    for (start, end, text) in &patches {
        out.push_str(&xml[done..*start]);
        out.push_str(text);
        done = *end;
    }
    out.push_str(&xml[done..]);
    out
}
