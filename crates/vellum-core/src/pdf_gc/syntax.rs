//! Byte-oriented PDF values. A literal, a hex string or a name always
//! occupies one token, even if its contents resemble an indirect reference.
use std::borrow::Cow;
use std::collections::BTreeMap;

pub(super) type Reference = (u32, u16);

#[derive(Debug)]
pub(super) enum Value<'a> {
    Number(u32),
    Name(Cow<'a, [u8]>),
    Ref(Reference),
    Dictionary,
    Other,
}

impl Value<'_> {
    pub(super) fn reference(&self) -> Option<Reference> {
        if let Self::Ref(id) = self {
            Some(*id)
        } else {
            None
        }
    }

    pub(super) fn number(&self) -> Option<u32> {
        if let Self::Number(n) = self {
            Some(*n)
        } else {
            None
        }
    }
}

#[derive(Debug, Default)]
pub(super) struct Fields<'a> {
    entries: BTreeMap<Cow<'a, [u8]>, Value<'a>>,
    pub refs: Vec<Reference>,
}

impl<'a> Fields<'a> {
    pub(super) fn get(&self, key: &[u8]) -> Option<&Value<'a>> {
        self.entries.get(key)
    }

    pub(super) fn kind(&self) -> Option<&[u8]> {
        if let Value::Name(name) = self.get(b"Type")? {
            Some(name)
        } else {
            None
        }
    }
}

#[derive(Clone, Copy)]
pub(super) struct Cursor<'a> {
    pub bytes: &'a [u8],
    pub pos: usize,
}

fn white(b: u8) -> bool {
    matches!(b, 0 | 9 | 10 | 12 | 13 | 32)
}

fn boundary(b: u8) -> bool {
    white(b) || b"()<>[]{}/%".contains(&b)
}

pub(super) fn uint(token: &[u8]) -> Option<u32> {
    if token.is_empty() || !token.iter().all(u8::is_ascii_digit) {
        return None;
    }
    std::str::from_utf8(token).ok()?.parse().ok()
}

fn name(token: &[u8]) -> Option<Cow<'_, [u8]>> {
    let mut raw = token.strip_prefix(b"/")?;
    if !raw.contains(&b'#') {
        return Some(Cow::Borrowed(raw));
    }
    let mut result = Vec::with_capacity(raw.len());
    while let Some((&byte, rest)) = raw.split_first() {
        raw = rest;
        if byte == b'#' {
            result.push(u8::from_str_radix(std::str::from_utf8(raw.get(..2)?).ok()?, 16).ok()?);
            raw = &raw[2..];
        } else {
            result.push(byte);
        }
    }
    Some(Cow::Owned(result))
}

impl<'a> Cursor<'a> {
    pub(super) fn skip(&mut self) {
        while let Some(&b) = self.bytes.get(self.pos) {
            if b == b'%' {
                while self
                    .bytes
                    .get(self.pos)
                    .is_some_and(|v| !matches!(v, b'\r' | b'\n'))
                {
                    self.pos += 1;
                }
            } else if white(b) {
                self.pos += 1;
            } else {
                break;
            }
        }
    }

    fn literal(&mut self) -> Option<()> {
        let mut depth = 1_usize;
        while depth > 0 {
            let b = *self.bytes.get(self.pos)?;
            self.pos += 1;
            match b {
                b'\\' => self.pos += 1,
                b'(' => depth += 1,
                b')' => depth -= 1,
                _ => (),
            }
        }
        Some(())
    }

    pub(super) fn token(&mut self) -> Option<&'a [u8]> {
        self.skip();
        let start = self.pos;
        let byte = *self.bytes.get(start)?;
        self.pos += 1;
        match byte {
            b'(' => self.literal()?,
            b'<' | b'>' if self.bytes.get(self.pos) == Some(&byte) => self.pos += 1,
            b'<' => loop {
                let next = *self.bytes.get(self.pos)?;
                self.pos += 1;
                if next == b'>' {
                    break;
                }
                if !white(next) && !next.is_ascii_hexdigit() {
                    return None;
                }
            },
            b'[' | b']' => (),
            b')' | b'>' | b'{' | b'}' => return None,
            _ => {
                while self.bytes.get(self.pos).is_some_and(|&b| !boundary(b)) {
                    self.pos += 1;
                }
            }
        }
        Some(&self.bytes[start..self.pos])
    }

    pub(super) fn integer(&mut self) -> Option<u32> {
        uint(self.token()?)
    }

    pub(super) fn consume(&mut self, expected: &[u8]) -> bool {
        let mut probe = *self;
        if probe.token() != Some(expected) {
            return false;
        }
        self.pos = probe.pos;
        true
    }

    pub(super) fn value(&mut self, fields: &mut Fields<'a>, depth: usize) -> Option<Value<'a>> {
        if depth > 64 {
            return None;
        }
        let token = self.token()?;
        match token {
            b"<<" => {
                while !self.consume(b">>") {
                    let key = name(self.token()?)?;
                    let value = self.value(fields, depth + 1)?;
                    if depth == 0 && fields.entries.insert(key, value).is_some() {
                        return None;
                    }
                }
                Some(Value::Dictionary)
            }
            b"[" => {
                while !self.consume(b"]") {
                    self.value(fields, depth + 1)?;
                }
                Some(Value::Other)
            }
            [b'/', ..] => Some(Value::Name(name(token)?)),
            b"true" | b"false" | b"null" | [b'(' | b'<', ..] => Some(Value::Other),
            _ => self.numeric(token, fields),
        }
    }

    fn numeric(&mut self, token: &[u8], fields: &mut Fields<'a>) -> Option<Value<'a>> {
        if let Some(id) = uint(token) {
            let mut probe = *self;
            if let Some(generation) = probe.integer()
                && probe.consume(b"R")
            {
                let reference = (id, u16::try_from(generation).ok()?);
                fields.refs.push(reference);
                self.pos = probe.pos;
                return Some(Value::Ref(reference));
            }
            return Some(Value::Number(id));
        }
        if let Some(n) = token.strip_prefix(b"+").and_then(uint) {
            return Some(Value::Number(n));
        }
        let number = std::str::from_utf8(token).ok()?.parse::<f64>().ok()?;
        number.is_finite().then_some(Value::Other)
    }
}
