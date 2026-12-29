//! Lossless PDF content-stream filter decoder (`/FlateDecode`, `/ASCIIHexDecode`),
//! tokenizer (including inline images `BI..ID..EI`), and string codec.

use super::pdf_parse::{
    decode_name_raw, find_dict_end, get_dict_value, is_delim, is_ws, latin1_to_string,
    skip_ws_comments, string_to_latin1,
};
use crate::zlib_inflate::zlib_inflate;

const MAX_CONTENT_INFLATE_BYTES: usize = 32 * 1024 * 1024;

#[derive(Debug, Clone)]
pub(crate) enum StreamToken {
    Number {
        raw: String,
        value: f64,
    },
    Name {
        raw: String,
    },
    Literal {
        raw: String,
        bytes: Vec<u8>,
    },
    Hex {
        raw: String,
        bytes: Vec<u8>,
    },
    Array {
        raw: String,
        items: Vec<StreamToken>,
    },
    Dict {
        raw: String,
    },
    InlineImage {
        raw: String,
    },
    Op {
        raw: String,
    },
}

impl StreamToken {
    pub(crate) fn raw(&self) -> &str {
        match self {
            Self::Number { raw, .. }
            | Self::Name { raw }
            | Self::Literal { raw, .. }
            | Self::Hex { raw, .. }
            | Self::Array { raw, .. }
            | Self::Dict { raw }
            | Self::InlineImage { raw }
            | Self::Op { raw } => raw,
        }
    }
}

fn decode_ascii_hex(data: &[u8]) -> Option<Vec<u8>> {
    let mut digits = Vec::with_capacity(data.len());
    for &b in data {
        if b == b'>' {
            break;
        }
        if is_ws(b) {
            continue;
        }
        if !b.is_ascii_hexdigit() {
            return None;
        }
        digits.push(b);
    }
    if digits.len() % 2 == 1 {
        digits.push(b'0');
    }
    let mut out = Vec::with_capacity(digits.len() / 2);
    for pair in digits.as_chunks::<2>().0 {
        let s = std::str::from_utf8(pair).ok()?;
        out.push(u8::from_str_radix(s, 16).ok()?);
    }
    Some(out)
}

/// Decodes `/Filter` streams supporting `/FlateDecode` (`/Fl`) and `/ASCIIHexDecode` (`/AHx`).
/// Returns `None` for any unsupported filter (e.g. `/ASCII85Decode`, `/LZWDecode`).
pub(crate) fn decode_content_stream_bytes(raw: &[u8], dict: &str) -> Option<Vec<u8>> {
    let Some(filter_raw) = get_dict_value(dict, "/Filter") else {
        return Some(raw.to_vec());
    };
    let filters: Vec<String> = if filter_raw.starts_with('[') && filter_raw.ends_with(']') {
        filter_raw[1..filter_raw.len() - 1]
            .split_whitespace()
            .map(ToString::to_string)
            .collect()
    } else {
        vec![filter_raw]
    };
    let mut cur = raw.to_vec();
    for f in filters {
        match f.as_str() {
            "/FlateDecode" | "/Fl" => {
                cur = zlib_inflate(&cur, MAX_CONTENT_INFLATE_BYTES).ok()?;
            }
            "/ASCIIHexDecode" | "/AHx" => {
                cur = decode_ascii_hex(&cur)?;
            }
            _ => return None,
        }
    }
    Some(cur)
}

pub(crate) fn decode_pdf_name(raw: &str) -> String {
    let stripped = raw.strip_prefix('/').unwrap_or(raw);
    decode_name_raw(stripped)
}

pub(crate) fn serialize_hex_string(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2 + 2);
    out.push('<');
    for &b in bytes {
        use std::fmt::Write;
        let _ = write!(out, "{b:02X}");
    }
    out.push('>');
    out
}

fn parse_literal_escape(bytes: &[u8], i: usize, out: &mut Vec<u8>) -> Option<usize> {
    let next = *bytes.get(i + 1)?;
    match next {
        b'n' => {
            out.push(0x0a);
            Some(i + 2)
        }
        b'r' => {
            out.push(0x0d);
            Some(i + 2)
        }
        b't' => {
            out.push(0x09);
            Some(i + 2)
        }
        b'b' => {
            out.push(0x08);
            Some(i + 2)
        }
        b'f' => {
            out.push(0x0c);
            Some(i + 2)
        }
        b'\n' => Some(i + 2),
        b'\r' => Some(
            i + if bytes.get(i + 2) == Some(&b'\n') {
                3
            } else {
                2
            },
        ),
        b'0'..=b'7' => {
            let mut val = u16::from(next - b'0');
            let mut step = 2usize;
            while step < 4
                && let Some(&d) = bytes.get(i + step)
                && (b'0'..=b'7').contains(&d)
            {
                val = val * 8 + u16::from(d - b'0');
                step += 1;
            }
            out.push((val & 0xff) as u8);
            Some(i + step)
        }
        _ => {
            out.push(next);
            Some(i + 2)
        }
    }
}

pub(crate) fn parse_literal_bytes(bytes: &[u8], start: usize) -> Option<(Vec<u8>, usize)> {
    if bytes.get(start) != Some(&b'(') {
        return None;
    }
    let mut out = Vec::new();
    let mut i = start + 1;
    let mut depth = 1usize;
    while i < bytes.len() && depth > 0 {
        let b = bytes[i];
        if b == b'\\' {
            i = parse_literal_escape(bytes, i, &mut out)?;
            continue;
        }
        if b == b'(' {
            depth += 1;
        } else if b == b')' {
            depth -= 1;
            if depth == 0 {
                return Some((out, i + 1));
            }
        }
        out.push(b);
        i += 1;
    }
    None
}

pub(crate) fn parse_hex_bytes(bytes: &[u8], start: usize) -> Option<(Vec<u8>, usize)> {
    if bytes.get(start) != Some(&b'<') || bytes.get(start + 1) == Some(&b'<') {
        return None;
    }
    let rel_close = bytes[start + 1..].iter().position(|&b| b == b'>')?;
    let end = start + 1 + rel_close + 1;
    let decoded = decode_ascii_hex(&bytes[start + 1..end - 1])?;
    Some((decoded, end))
}

/// Decodes a PDF literal or hex text string (handling UTF-16BE BOM `FE FF`).
pub(crate) fn decode_pdf_text_value(raw: &str) -> String {
    let bytes = string_to_latin1(raw.trim());
    let decoded = if bytes.first() == Some(&b'(') {
        parse_literal_bytes(&bytes, 0).map(|(b, _)| b)
    } else if bytes.first() == Some(&b'<') {
        parse_hex_bytes(&bytes, 0).map(|(b, _)| b)
    } else {
        None
    };
    let Some(data) = decoded else {
        return String::new();
    };
    if data.len() >= 2 && data[0] == 0xfe && data[1] == 0xff {
        let units: Vec<u16> = data[2..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    latin1_to_string(&data)
}

fn skip_inline_image_data(bytes: &[u8], id_pos: usize) -> Option<usize> {
    let mut j = id_pos + 3;
    while j + 2 < bytes.len() {
        let after = j + 3;
        let end_ok = after >= bytes.len() || is_ws(bytes[after]) || is_delim(bytes[after]);
        if is_ws(bytes[j]) && bytes[j + 1] == b'E' && bytes[j + 2] == b'I' && end_ok {
            return Some(after);
        }
        j += 1;
    }
    None
}

fn read_inline_image_end(bytes: &[u8], start: usize) -> Option<usize> {
    let mut i = skip_ws_comments(bytes, start + 2);
    while i < bytes.len() {
        if bytes[i] == b'(' {
            let (_, end) = parse_literal_bytes(bytes, i)?;
            i = end;
            continue;
        }
        if bytes.get(i..i + 2) == Some(b"ID") {
            let prev_ok = i == 0 || is_ws(bytes[i - 1]) || is_delim(bytes[i - 1]);
            let next_ok = bytes.get(i + 2).is_none_or(|&b| is_ws(b));
            if prev_ok && next_ok {
                return skip_inline_image_data(bytes, i);
            }
        }
        i += 1;
    }
    None
}

fn read_atom_end(bytes: &[u8], start: usize) -> usize {
    let mut i = start;
    while i < bytes.len() && !is_ws(bytes[i]) && !is_delim(bytes[i]) {
        i += 1;
    }
    i
}

fn parse_array_token(bytes: &[u8], start: usize, depth: usize) -> Option<(StreamToken, usize)> {
    if depth > 32 {
        return None;
    }
    let mut items = Vec::new();
    let mut i = skip_ws_comments(bytes, start + 1);
    while i < bytes.len() && bytes[i] != b']' {
        let (tok, end) = read_single_token(bytes, i, depth + 1)?;
        items.push(tok);
        i = skip_ws_comments(bytes, end);
    }
    if bytes.get(i) != Some(&b']') {
        return None;
    }
    Some((
        StreamToken::Array {
            raw: latin1_to_string(&bytes[start..=i]),
            items,
        },
        i + 1,
    ))
}

fn read_single_token(bytes: &[u8], start: usize, depth: usize) -> Option<(StreamToken, usize)> {
    let pos = skip_ws_comments(bytes, start);
    let b = *bytes.get(pos)?;
    if b == b'(' {
        let (decoded, end) = parse_literal_bytes(bytes, pos)?;
        return Some((
            StreamToken::Literal {
                raw: latin1_to_string(&bytes[pos..end]),
                bytes: decoded,
            },
            end,
        ));
    }
    if b == b'<' {
        if bytes.get(pos + 1) == Some(&b'<') {
            let end = find_dict_end(bytes, pos, depth)?;
            return Some((
                StreamToken::Dict {
                    raw: latin1_to_string(&bytes[pos..end]),
                },
                end,
            ));
        }
        let (decoded, end) = parse_hex_bytes(bytes, pos)?;
        return Some((
            StreamToken::Hex {
                raw: latin1_to_string(&bytes[pos..end]),
                bytes: decoded,
            },
            end,
        ));
    }
    if b == b'[' {
        return parse_array_token(bytes, pos, depth);
    }
    if b == b'/' {
        let end = read_atom_end(bytes, pos + 1);
        return Some((
            StreamToken::Name {
                raw: latin1_to_string(&bytes[pos..end]),
            },
            end,
        ));
    }
    let end = read_atom_end(bytes, pos);
    if end == pos {
        return None;
    }
    let raw = latin1_to_string(&bytes[pos..end]);
    if raw == "BI" {
        let img_end = read_inline_image_end(bytes, pos)?;
        return Some((
            StreamToken::InlineImage {
                raw: latin1_to_string(&bytes[pos..img_end]),
            },
            img_end,
        ));
    }
    if let Ok(value) = raw.parse::<f64>()
        && value.is_finite()
        && !raw.chars().any(|c| c.is_ascii_alphabetic())
    {
        return Some((StreamToken::Number { raw, value }, end));
    }
    Some((StreamToken::Op { raw }, end))
}

pub(crate) fn tokenize_content_stream(bytes: &[u8]) -> Option<Vec<StreamToken>> {
    let mut tokens = Vec::new();
    let mut i = skip_ws_comments(bytes, 0);
    while i < bytes.len() {
        let (tok, end) = read_single_token(bytes, i, 0)?;
        tokens.push(tok);
        i = skip_ws_comments(bytes, end);
    }
    Some(tokens)
}
