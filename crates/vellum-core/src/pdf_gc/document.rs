//! Parse one unambiguous revision. Compressed object tables and updates
//! require a full revision resolver, so never propose edits for those here.
use std::collections::BTreeMap;

use super::syntax::{Cursor, Fields, Reference, Value, uint};

#[derive(Debug)]
pub(super) struct Object<'a> {
    pub generation: u16,
    pub fields: Fields<'a>,
    pub stream: Option<(&'a [u8], &'a [u8])>,
    number: Option<u32>,
    offset: usize,
}

#[derive(Default)]
pub(super) struct Document<'a> {
    pub objects: BTreeMap<u32, Object<'a>>,
    pub roots: Vec<Reference>,
    forward_lengths: BTreeMap<Reference, usize>,
    offsets: Option<BTreeMap<Reference, usize>>,
}

fn header(cursor: &mut Cursor, number: u32) -> Option<Reference> {
    let generation = u16::try_from(cursor.integer()?).ok()?;
    (number > 0 && cursor.consume(b"obj")).then_some((number, generation))
}

fn xref_rows(cursor: &mut Cursor) -> Option<BTreeMap<Reference, usize>> {
    let mut offsets = BTreeMap::new();
    while !cursor.consume(b"trailer") {
        let first = cursor.integer()?;
        let count = cursor.integer()?;
        for id in first..first.checked_add(count)? {
            let offset = cursor.integer()? as usize;
            let generation = u16::try_from(cursor.integer()?).ok()?;
            match cursor.token()? {
                b"f" => (),
                b"n" => {
                    if offsets.insert((id, generation), offset).is_some() {
                        return None;
                    }
                }
                _ => return None,
            }
        }
    }
    Some(offsets)
}

// Forward lengths are read only at classic xref offsets. The main scan
// subsequently has to encounter that exact object at the same offset.
fn length_offsets(bytes: &[u8]) -> Option<BTreeMap<Reference, usize>> {
    let marker = b"startxref";
    let pos = bytes.windows(marker.len()).rposition(|w| w == marker)?;
    let mut cursor = Cursor {
        bytes,
        pos: pos + marker.len(),
    };
    cursor.pos = cursor.integer()? as usize;
    if !cursor.consume(b"xref") {
        return None;
    }
    xref_rows(&mut cursor)
}

fn payload<'a>(cursor: &mut Cursor<'a>, length: usize) -> Option<&'a [u8]> {
    let start = cursor.pos;
    let skip = match cursor.bytes.get(start..)? {
        [b'\r', b'\n', ..] => 2,
        [b'\n' | b'\r', ..] => 1,
        _ => return None,
    };
    let begin = start + skip;
    cursor.pos = begin.checked_add(length)?;
    let data = cursor.bytes.get(begin..cursor.pos)?;
    let tail = cursor.bytes.get(cursor.pos..)?;
    cursor.pos += match tail {
        [b'\r', b'\n', ..] => 2,
        [b'\n' | b'\r', ..] => 1,
        _ => 0,
    };
    if !cursor.bytes[cursor.pos..].starts_with(b"endstream") || !cursor.consume(b"endstream") {
        return None;
    }
    Some(data)
}

impl<'a> Document<'a> {
    fn length(&mut self, bytes: &[u8], value: &Value) -> Option<usize> {
        if let Some(n) = value.number() {
            return Some(n as usize);
        }
        let reference = value.reference()?;
        if let Some(obj) = self.objects.get(&reference.0) {
            return (obj.generation == reference.1).then_some(obj.number? as usize);
        }
        if self.offsets.is_none() {
            self.offsets = Some(length_offsets(bytes)?);
        }
        let pos = *self.offsets.as_ref()?.get(&reference)?;
        let mut cursor = Cursor { bytes, pos };
        let number = cursor.integer()?;
        if header(&mut cursor, number)? != reference {
            return None;
        }
        let n = cursor.integer()?;
        if !cursor.consume(b"endobj") {
            return None;
        }
        self.forward_lengths.insert(reference, pos);
        Some(n as usize)
    }

    fn trailer(&mut self, fields: &Fields) -> Option<()> {
        if !self.roots.is_empty()
            || fields.get(b"Prev").is_some()
            || fields.get(b"XRefStm").is_some()
        {
            return None;
        }
        self.roots.push(fields.get(b"Root")?.reference()?);
        for key in [b"Info".as_slice(), b"Encrypt"] {
            if let Some(value) = fields.get(key) {
                self.roots.push(value.reference()?);
            }
        }
        Some(())
    }

    fn object(&mut self, cursor: &mut Cursor<'a>, offset: usize, id: u32) -> Option<()> {
        let (_, generation) = header(cursor, id)?;
        cursor.skip();
        let start = cursor.pos;
        let mut fields = Fields::default();
        let value = cursor.value(&mut fields, 0)?;
        let end = cursor.pos;
        let stream = if cursor.consume(b"stream") {
            if !matches!(value, Value::Dictionary) {
                return None;
            }
            let length = self.length(cursor.bytes, fields.get(b"Length")?)?;
            Some((&cursor.bytes[start..end], payload(cursor, length)?))
        } else {
            None
        };
        if !cursor.consume(b"endobj") || self.objects.contains_key(&id) {
            return None;
        }
        match fields.kind() {
            Some(b"ObjStm") => return None,
            Some(b"XRef") => self.trailer(&fields)?,
            _ => (),
        }
        self.objects.insert(
            id,
            Object {
                generation,
                fields,
                stream,
                number: value.number(),
                offset,
            },
        );
        Some(())
    }

    pub(super) fn read(&mut self, bytes: &'a [u8]) -> Option<()> {
        let mut cursor = Cursor { bytes, pos: 0 };
        loop {
            cursor.skip();
            let offset = cursor.pos;
            if offset == bytes.len() {
                break;
            }
            match cursor.token()? {
                token @ (b"xref" | b"trailer") => {
                    if token == b"xref" {
                        let rows = xref_rows(&mut cursor)?;
                        if self.offsets.as_ref().is_some_and(|table| *table != rows) {
                            return None;
                        }
                    }
                    let mut fields = Fields::default();
                    if !matches!(cursor.value(&mut fields, 0)?, Value::Dictionary) {
                        return None;
                    }
                    self.trailer(&fields)?;
                }
                b"startxref" => {
                    cursor.integer()?;
                    cursor.skip();
                    if cursor.pos != bytes.len() {
                        return None;
                    }
                }
                token => self.object(&mut cursor, offset, uint(token)?)?,
            }
        }
        for (&(id, generation), &offset) in &self.forward_lengths {
            let object = self.objects.get(&id)?;
            if object.offset != offset || object.generation != generation || object.number.is_none()
            {
                return None;
            }
        }
        let root = self.objects.get(&self.roots.first()?.0)?;
        (root.fields.kind() == Some(b"Catalog") && root.stream.is_none()).then_some(())
    }
}
