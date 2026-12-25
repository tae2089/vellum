//! Zero-DOM byte-slice streaming XML tokenizer with depth and entity guards.

use thiserror::Error;

pub const MAX_XML_DEPTH: usize = 128;
pub const MAX_XML_ENTITY_EXPANSIONS: usize = 100_000;
pub const MAX_XML_INPUT_BYTES: usize = 128 * 1024 * 1024;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum XmlStreamError {
    #[error("XML input exceeds maximum allowed size ({0} bytes)")]
    InputTooLarge(usize),
    #[error("XML nesting depth exceeds limit ({0})")]
    MaxDepthExceeded(usize),
    #[error("XML entity expansion budget exceeded ({0})")]
    EntityLimitExceeded(usize),
    #[error("invalid UTF-8 slice in XML stream")]
    InvalidUtf8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum XmlToken<'a> {
    StartElement {
        name: &'a str,
        attrs_raw: &'a str,
        self_closing: bool,
    },
    EndElement {
        name: &'a str,
    },
    Text(&'a str),
    CData(&'a str),
}

#[derive(Debug)]
pub struct XmlStreamTokenizer<'a> {
    bytes: &'a [u8],
    pos: usize,
    depth: usize,
    max_depth: usize,
}

impl<'a> XmlStreamTokenizer<'a> {
    pub fn new(xml: &'a str) -> Result<Self, XmlStreamError> {
        Self::with_max_depth(xml, MAX_XML_DEPTH)
    }

    pub fn with_max_depth(xml: &'a str, max_depth: usize) -> Result<Self, XmlStreamError> {
        if xml.len() > MAX_XML_INPUT_BYTES {
            return Err(XmlStreamError::InputTooLarge(MAX_XML_INPUT_BYTES));
        }
        Ok(Self {
            bytes: xml.as_bytes(),
            pos: 0,
            depth: 0,
            max_depth,
        })
    }

    #[must_use]
    pub fn depth(&self) -> usize {
        self.depth
    }

    fn slice_str(&self, start: usize, end: usize) -> Result<&'a str, XmlStreamError> {
        std::str::from_utf8(&self.bytes[start..end]).map_err(|_| XmlStreamError::InvalidUtf8)
    }

    fn find_subslice(&self, needle: &[u8]) -> Option<usize> {
        let haystack = &self.bytes[self.pos..];
        if needle.is_empty() {
            return Some(self.pos);
        }
        haystack
            .windows(needle.len())
            .position(|w| w == needle)
            .map(|rel| self.pos + rel)
    }

    fn find_tag_end(&self, start: usize) -> Option<usize> {
        let mut i = start;
        let mut quote: Option<u8> = None;
        while i < self.bytes.len() {
            let b = self.bytes[i];
            match quote {
                Some(q) if b == q => quote = None,
                None if b == b'"' || b == b'\'' => quote = Some(b),
                None if b == b'>' => return Some(i),
                Some(_) | None => {}
            }
            i += 1;
        }
        None
    }

    fn skip_special(&mut self) -> Result<Option<XmlToken<'a>>, XmlStreamError> {
        let rest = &self.bytes[self.pos..];
        if rest.starts_with(b"<!--") {
            self.pos += 4;
            self.pos = self
                .find_subslice(b"-->")
                .map_or(self.bytes.len(), |i| i + 3);
            return Ok(None);
        }
        if rest.starts_with(b"<![CDATA[") {
            self.pos += 9;
            let end = self.find_subslice(b"]]>").unwrap_or(self.bytes.len());
            let body = self.slice_str(self.pos, end)?;
            self.pos = (end + 3).min(self.bytes.len());
            return Ok(Some(XmlToken::CData(body)));
        }
        if rest.starts_with(b"<?") {
            self.pos += 2;
            self.pos = self
                .find_subslice(b"?>")
                .map_or(self.bytes.len(), |i| i + 2);
            return Ok(None);
        }
        if rest.starts_with(b"<!") {
            // Skip <!DOCTYPE ...> including optional internal subset without expanding entities.
            self.pos += 2;
            let mut bracket_depth = 0usize;
            while self.pos < self.bytes.len() {
                let b = self.bytes[self.pos];
                self.pos += 1;
                if b == b'[' {
                    bracket_depth += 1;
                } else if b == b']' {
                    bracket_depth = bracket_depth.saturating_sub(1);
                } else if b == b'>' && bracket_depth == 0 {
                    break;
                }
            }
            return Ok(None);
        }
        Ok(None)
    }

    fn read_tag(&mut self) -> Result<Option<XmlToken<'a>>, XmlStreamError> {
        if self.bytes[self.pos..].starts_with(b"<!--")
            || self.bytes[self.pos..].starts_with(b"<![CDATA[")
            || self.bytes[self.pos..].starts_with(b"<?")
            || self.bytes[self.pos..].starts_with(b"<!")
        {
            return self.skip_special();
        }
        let is_close = self.pos + 1 < self.bytes.len() && self.bytes[self.pos + 1] == b'/';
        let name_start = if is_close { self.pos + 2 } else { self.pos + 1 };
        let Some(gt) = self.find_tag_end(name_start) else {
            self.pos = self.bytes.len();
            return Ok(None);
        };
        let inner = self.slice_str(name_start, gt)?;
        self.pos = gt + 1;

        if is_close {
            let name = inner.trim();
            self.depth = self.depth.saturating_sub(1);
            return Ok(Some(XmlToken::EndElement { name }));
        }

        let trimmed = inner.trim_end();
        let (content, self_closing) = match trimmed.strip_suffix('/') {
            Some(c) => (c.trim_end(), true),
            None => (trimmed, false),
        };
        let split_at = content
            .find(|c: char| c.is_ascii_whitespace())
            .unwrap_or(content.len());
        let name = &content[..split_at];
        let attrs_raw = content[split_at..].trim();
        if !self_closing {
            if self.depth >= self.max_depth {
                return Err(XmlStreamError::MaxDepthExceeded(self.max_depth));
            }
            self.depth += 1;
        }
        Ok(Some(XmlToken::StartElement {
            name,
            attrs_raw,
            self_closing,
        }))
    }

    pub fn next_token(&mut self) -> Result<Option<XmlToken<'a>>, XmlStreamError> {
        while self.pos < self.bytes.len() {
            if self.bytes[self.pos] == b'<' {
                if let Some(tok) = self.read_tag()? {
                    return Ok(Some(tok));
                }
                continue;
            }
            let start = self.pos;
            while self.pos < self.bytes.len() && self.bytes[self.pos] != b'<' {
                self.pos += 1;
            }
            let text = self.slice_str(start, self.pos)?;
            if !text.is_empty() {
                return Ok(Some(XmlToken::Text(text)));
            }
        }
        Ok(None)
    }
}

/// Returns the local name after a namespace prefix (e.g. `"w:p"` -> `"p"`).
#[must_use]
pub fn local_name(tag: &str) -> &str {
    tag.rsplit_once(':').map_or(tag, |(_, local)| local)
}

/// Finds a raw XML attribute value by exact name or local name without allocating.
#[must_use]
pub fn find_attr<'a>(attrs_raw: &'a str, target: &str) -> Option<&'a str> {
    let bytes = attrs_raw.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let name_start = i;
        while i < bytes.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'=' {
            i += 1;
        }
        let name = attrs_raw.get(name_start..i)?;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'=' {
            continue;
        }
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            return None;
        }
        let quote = bytes[i];
        if quote != b'"' && quote != b'\'' {
            continue;
        }
        i += 1;
        let val_start = i;
        while i < bytes.len() && bytes[i] != quote {
            i += 1;
        }
        let val = attrs_raw.get(val_start..i)?;
        if i < bytes.len() {
            i += 1;
        }
        if name == target || (!target.contains(':') && local_name(name) == target) {
            return Some(val);
        }
    }
    None
}

fn decode_numeric_entity(body: &str) -> Option<char> {
    let parsed = if let Some(hex) = body.strip_prefix('x').or_else(|| body.strip_prefix('X')) {
        u32::from_str_radix(hex, 16).ok()
    } else {
        body.parse::<u32>().ok()
    };
    parsed.and_then(char::from_u32)
}

/// Decodes predefined and numeric XML entities with an expansion budget guard.
pub fn decode_entities_bounded(
    raw: &str,
    expansions: &mut usize,
) -> Result<String, XmlStreamError> {
    if !raw.contains('&') {
        return Ok(raw.to_string());
    }
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let tail = &rest[amp + 1..];
        let Some(semi) = tail.find(';').filter(|&s| s > 0 && s <= 12) else {
            out.push('&');
            rest = tail;
            continue;
        };
        let entity = &tail[..semi];
        let decoded = match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            other if other.starts_with('#') => decode_numeric_entity(&other[1..]),
            _ => None,
        };
        if let Some(ch) = decoded {
            *expansions += 1;
            if *expansions > MAX_XML_ENTITY_EXPANSIONS {
                return Err(XmlStreamError::EntityLimitExceeded(
                    MAX_XML_ENTITY_EXPANSIONS,
                ));
            }
            out.push(ch);
            rest = &tail[semi + 1..];
        } else {
            out.push('&');
            rest = tail;
        }
    }
    out.push_str(rest);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokenizes_elements_attributes_cdata_and_comments() {
        let xml = r#"<?xml version="1.0"?><!-- comment --><root a="1" w:b='2'><t><![CDATA[a<b]]></t><empty/></root>"#;
        let mut tok = XmlStreamTokenizer::new(xml).expect("init");
        let mut names = Vec::new();
        while let Some(token) = tok.next_token().expect("token") {
            match token {
                XmlToken::StartElement {
                    name,
                    attrs_raw,
                    self_closing,
                } => {
                    if name == "root" {
                        assert_eq!(find_attr(attrs_raw, "a"), Some("1"));
                        assert_eq!(find_attr(attrs_raw, "b"), Some("2"));
                        assert_eq!(find_attr(attrs_raw, "w:b"), Some("2"));
                    }
                    names.push((name.to_string(), self_closing));
                }
                XmlToken::CData(c) => assert_eq!(c, "a<b"),
                _ => {}
            }
        }
        assert_eq!(
            names,
            vec![
                ("root".to_string(), false),
                ("t".to_string(), false),
                ("empty".to_string(), true)
            ]
        );
    }

    #[test]
    fn enforces_max_nesting_depth() {
        let xml = "<a><b><c><d/></c></b></a>";
        let mut tok = XmlStreamTokenizer::with_max_depth(xml, 2).expect("init");
        let mut hit_err = false;
        while let Ok(Some(_)) = tok.next_token() {}
        if let Err(XmlStreamError::MaxDepthExceeded(2)) = XmlStreamTokenizer::with_max_depth(xml, 2)
            .and_then(|mut t| {
                while t.next_token()?.is_some() {}
                Ok(())
            })
        {
            hit_err = true;
        }
        assert!(hit_err);
    }

    #[test]
    fn decodes_korean_entities_and_guards_budget() {
        let mut budget = 0;
        let out = decode_entities_bounded("안녕 &amp; &#xD55C;&#44544; &lt;OK&gt;", &mut budget)
            .expect("decode");
        assert_eq!(out, "안녕 & 한글 <OK>");
        assert_eq!(budget, 5);

        let mut overflow = MAX_XML_ENTITY_EXPANSIONS;
        let err = decode_entities_bounded("&amp;", &mut overflow).expect_err("limit");
        assert_eq!(
            err,
            XmlStreamError::EntityLimitExceeded(MAX_XML_ENTITY_EXPANSIONS)
        );
    }
}
