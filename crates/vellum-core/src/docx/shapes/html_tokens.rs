//! Tokenizer for the supported subset of imported HTML.

pub(super) struct HtmlTag<'a> {
    pub(super) name: String,
    attrs: &'a str,
    pub(super) closing: bool,
    pub(super) self_closing: bool,
}

impl<'a> HtmlTag<'a> {
    pub(super) fn attr(&self, key: &str) -> Option<&'a str> {
        let mut attrs = self.attrs;
        while !attrs.is_empty() {
            attrs = attrs.trim_start();
            let end = attrs
                .find(|c: char| c == '=' || c.is_ascii_whitespace())
                .unwrap_or(attrs.len());
            let (name, next) = attrs.split_at(end);
            let Some(value) = next.trim_start().strip_prefix('=') else {
                attrs = next;
                continue;
            };
            let value = value.trim_start();
            let (value, rest) = if let Some(quote @ ('\'' | '"')) = value.chars().next() {
                value[1..].split_once(quote)?
            } else {
                value.split_at(value.find(char::is_whitespace).unwrap_or(value.len()))
            };
            if name.eq_ignore_ascii_case(key) {
                return Some(value);
            }
            attrs = rest;
        }
        None
    }
}

pub(super) enum Token<'a> {
    Tag(HtmlTag<'a>),
    Text(&'a str),
    Styles(&'a str),
}

impl<'a> Token<'a> {
    pub(super) fn style_sheet(self) -> Option<&'a str> {
        match self {
            Self::Styles(css) => Some(css),
            _ => None,
        }
    }
}

pub(super) struct Tokens<'a>(&'a str);

impl<'a> Tokens<'a> {
    pub(super) fn new(html: &'a str) -> Self {
        Self(html)
    }
}

fn tag_end(text: &str) -> Option<usize> {
    let mut quote = None;
    for (i, byte) in text.bytes().enumerate() {
        match (quote, byte) {
            (None, b'>') => return Some(i),
            (None, b'\'' | b'"') => quote = Some(byte),
            (Some(open), byte) if open == byte => quote = None,
            _ => {}
        }
    }
    None
}

fn raw_contents<'a>(text: &'a str, name: &str) -> (&'a str, &'a str) {
    let close = format!("</{name}>");
    let Some(i) = text
        .as_bytes()
        .windows(close.len())
        .position(|bytes| bytes.eq_ignore_ascii_case(close.as_bytes()))
    else {
        return (text, "");
    };
    (&text[..i], &text[i + close.len()..])
}

impl<'a> Iterator for Tokens<'a> {
    type Item = Token<'a>;

    fn next(&mut self) -> Option<Self::Item> {
        while !self.0.is_empty() {
            if let Some(comment) = self.0.strip_prefix("<!--") {
                self.0 = comment.split_once("-->")?.1;
                continue;
            }
            let start = self.0.find('<').unwrap_or(self.0.len());
            if start > 0 {
                let (text, rest) = self.0.split_at(start);
                self.0 = rest;
                return Some(Token::Text(text));
            }
            let body = &self.0[1..];
            let name = body.trim_start_matches('/');
            if name.starts_with(['!', '?']) {
                self.0 = body.split_once('>')?.1;
                continue;
            }
            if !name.as_bytes().first().is_some_and(u8::is_ascii_alphabetic) {
                self.0 = body;
                return Some(Token::Text("<"));
            }
            let end = tag_end(body)?;
            let tag = body[..end].trim_end();
            self.0 = &body[end + 1..];
            let closing = tag.starts_with('/');
            let self_closing = tag.ends_with('/');
            let tag = tag.trim_start_matches('/').trim_end_matches('/');
            let (name, attrs) = tag.split_at(
                tag.find(|c: char| c.is_ascii_whitespace())
                    .unwrap_or(tag.len()),
            );
            let name = name.to_ascii_lowercase();
            if !closing && !self_closing && matches!(name.as_str(), "script" | "style") {
                let (raw, tail) = raw_contents(self.0, &name);
                self.0 = tail;
                if name == "style" {
                    return Some(Token::Styles(raw));
                }
                continue;
            }
            return Some(Token::Tag(HtmlTag {
                name,
                attrs,
                closing,
                self_closing,
            }));
        }
        None
    }
}
