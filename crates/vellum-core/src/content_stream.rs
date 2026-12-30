//! Lossless literal/hex/kerning-`TJ` text redactor inside PDF `BT ... ET` blocks (#4047).
//! Uses `pdf_type3_redact::tokenizer::tokenize_content_stream` to skip comments, non-text
//! operators, and inline images while handling octal escapes and line continuations.

use crate::pdf_type3_redact::pdf_parse::{latin1_to_string, string_to_latin1};
use crate::pdf_type3_redact::tokenizer::{
    StreamToken, serialize_hex_string, tokenize_content_stream,
};

fn escape_pdf_literal(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if matches!(ch, '\\' | '(' | ')') {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

fn decode_str_token(bytes: &[u8]) -> (String, bool) {
    if bytes.starts_with(&[0xfe, 0xff]) {
        let units: Vec<u16> = bytes[2..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        (String::from_utf16_lossy(&units), true)
    } else if let Ok(s) = std::str::from_utf8(bytes) {
        (s.to_string(), false)
    } else {
        (latin1_to_string(bytes), false)
    }
}

fn encode_str_token(text: &str, is_hex: bool, utf16_be: bool) -> String {
    if !is_hex && !utf16_be {
        return format!("({})", escape_pdf_literal(text));
    }
    if utf16_be {
        let mut raw = vec![0xfe, 0xff];
        for unit in text.encode_utf16() {
            raw.extend_from_slice(&unit.to_be_bytes());
        }
        return serialize_hex_string(&raw);
    }
    serialize_hex_string(text.as_bytes())
}

fn rewrite_single_string(raw: &str, bytes: &[u8], is_hex: bool, target: &str) -> (String, usize) {
    let (decoded, utf16_be) = decode_str_token(bytes);
    let count = decoded.matches(target).count();
    if count == 0 {
        return (raw.to_string(), 0);
    }
    (
        encode_str_token(&decoded.replace(target, ""), is_hex, utf16_be),
        count,
    )
}

fn rewrite_tj_array(items: &[StreamToken], target: &str) -> (String, usize) {
    // First track decoded segments so matches spanning kerning numbers (e.g. [(SE) -10 (CRET)]) work.
    let mut seg_meta: Vec<(usize, String, bool, bool)> = Vec::new();
    let mut combined = String::new();
    let mut char_ranges: Vec<(usize, usize)> = Vec::new();
    for (idx, item) in items.iter().enumerate() {
        let (bytes, is_hex) = match item {
            StreamToken::Literal { bytes, .. } => (bytes.as_slice(), false),
            StreamToken::Hex { bytes, .. } => (bytes.as_slice(), true),
            _ => continue,
        };
        let (decoded, utf16_be) = decode_str_token(bytes);
        let start = combined.len();
        combined.push_str(&decoded);
        char_ranges.push((start, combined.len()));
        seg_meta.push((idx, decoded, is_hex, utf16_be));
    }
    let mut drop_mask = vec![false; combined.len()];
    let mut replacements = 0usize;
    let mut search = 0usize;
    while let Some(rel) = combined[search..].find(target) {
        let abs = search + rel;
        for b in &mut drop_mask[abs..abs + target.len()] {
            *b = true;
        }
        replacements += 1;
        search = abs + target.len();
    }
    if replacements == 0 {
        let raw = items
            .iter()
            .map(StreamToken::raw)
            .collect::<Vec<_>>()
            .join(" ");
        return (format!("[{raw}]"), 0);
    }
    let mut updated_map = std::collections::BTreeMap::new();
    for ((idx, decoded, is_hex, utf16_be), (c_start, _c_end)) in
        seg_meta.into_iter().zip(char_ranges)
    {
        let kept: String = decoded
            .char_indices()
            .filter_map(|(off, ch)| {
                let slice = &drop_mask[c_start + off..c_start + off + ch.len_utf8()];
                (!slice.iter().any(|&d| d)).then_some(ch)
            })
            .collect();
        let next_raw = if kept.len() == decoded.len() {
            items[idx].raw().to_string()
        } else {
            encode_str_token(&kept, is_hex, utf16_be)
        };
        updated_map.insert(idx, next_raw);
    }
    let rendered = items
        .iter()
        .enumerate()
        .map(|(i, tok)| {
            updated_map
                .get(&i)
                .map_or_else(|| tok.raw().to_string(), String::clone)
        })
        .collect::<Vec<_>>()
        .join(" ");
    (format!("[{rendered}]"), replacements)
}

/// Selectively removes occurrences of `target` from PDF literal, hex, and kerning-split `TJ`
/// strings inside `BT ... ET` blocks while ignoring comments, non-text operators, and inline
/// images (#4047).
#[must_use]
pub fn redact_content_stream_text(stream: &str, target: &str) -> (String, usize) {
    if target.is_empty() {
        return (stream.to_string(), 0);
    }
    let Some(tokens) = tokenize_content_stream(&string_to_latin1(stream)) else {
        return (stream.to_string(), 0);
    };
    let (mut in_text, mut total) = (false, 0usize);
    let mut out_toks = Vec::with_capacity(tokens.len());
    for tok in &tokens {
        match tok {
            StreamToken::Op { raw } if raw == "BT" => {
                in_text = true;
                out_toks.push(raw.clone());
            }
            StreamToken::Op { raw } if raw == "ET" => {
                in_text = false;
                out_toks.push(raw.clone());
            }
            StreamToken::Literal { raw, bytes } if in_text => {
                let (next, c) = rewrite_single_string(raw, bytes, false, target);
                total += c;
                out_toks.push(next);
            }
            StreamToken::Hex { raw, bytes } if in_text => {
                let (next, c) = rewrite_single_string(raw, bytes, true, target);
                total += c;
                out_toks.push(next);
            }
            StreamToken::Array { items, raw } if in_text => {
                let (next, c) = rewrite_tj_array(items, target);
                total += c;
                out_toks.push(if c > 0 { next } else { raw.clone() });
            }
            other => out_toks.push(other.raw().to_string()),
        }
    }
    if total == 0 {
        return (stream.to_string(), 0);
    }
    (out_toks.join(" "), total)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_tj_and_tj_array_without_dropping_siblings() {
        let stream = "q (SECRET outside) BT /F1 12 Tf (Hello SECRET World) Tj [(Keep ) -20 (SECRET) 10 ( End)] TJ ET Q";
        let (out, count) = redact_content_stream_text(stream, "SECRET");
        assert_eq!(count, 2);
        assert!(out.contains("(SECRET outside)"));
        assert!(out.contains("(Hello  World) Tj"));
        assert!(out.contains("[(Keep ) -20 () 10 ( End)] TJ"));
    }

    #[test]
    fn handles_escaped_parens_and_empty_target() {
        let stream = r"BT (User \(ID: 999\) ok) Tj ET";
        let (out, count) = redact_content_stream_text(stream, "ID: 999");
        assert_eq!(count, 1);
        assert_eq!(out, r"BT (User \(\) ok) Tj ET");

        let (same, zero) = redact_content_stream_text(stream, "");
        assert_eq!(zero, 0);
        assert_eq!(same, stream);
    }

    #[test]
    fn handles_octal_continuations_hex_and_kerning_split_tj() {
        let stream = "% BT (comment)\nBT /F1 12 Tf (SEC\\\n\\122ET) Tj <534543524554> Tj [(SE) -15 (CRET) 10 ( KEEP)] TJ ET";
        let (out, count) = redact_content_stream_text(stream, "SECRET");
        assert_eq!(count, 3);
        assert!(out.contains("() Tj"));
        assert!(out.contains("<> Tj"));
        assert!(out.contains("[() -15 () 10 ( KEEP)] TJ"));
    }
}
