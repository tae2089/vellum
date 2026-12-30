//! PDFDocEncoding / UTF-16BE·LE / UTF-8 metadata decoding, `<FEFF...>` Unicode encoding,
//! boundary-safe token scrubbing (incl. 2-char Hangul particles), and XMP XML scrubbing (#3957).

use std::collections::BTreeSet;
#[cfg(test)]
use std::fmt::Write as _;

const KOREAN_PARTICLES: &[&str] = &[
    "에서", "에게", "으로", "귀하", "의", "은", "는", "이", "가", "을", "를", "에", "께", "로",
    "과", "와", "도", "만", "님", "씨",
];

fn pdf_doc_encoding_char(b: u8) -> char {
    match b {
        128 => '\u{2022}',
        129 => '\u{2020}',
        130 => '\u{2021}',
        131 => '\u{2026}',
        132 => '\u{2014}',
        133 => '\u{2013}',
        134 => '\u{0192}',
        135 => '\u{2044}',
        136 => '\u{2039}',
        137 => '\u{203A}',
        138 => '\u{2212}',
        139 => '\u{2030}',
        140 => '\u{201E}',
        141 => '\u{201C}',
        142 => '\u{201D}',
        143 => '\u{2018}',
        144 => '\u{2019}',
        145 => '\u{201A}',
        146 => '\u{2122}',
        147 => '\u{FB01}',
        148 => '\u{FB02}',
        149 => '\u{0141}',
        150 => '\u{0152}',
        151 => '\u{0160}',
        152 => '\u{0178}',
        153 => '\u{017D}',
        154 => '\u{0131}',
        155 => '\u{0142}',
        156 => '\u{0153}',
        157 => '\u{0161}',
        158 => '\u{017E}',
        159 => '\u{FFFD}',
        160 => '\u{20AC}',
        173 => '\u{00AD}',
        _ => char::from(b),
    }
}

pub(crate) fn decode_pdf_doc_encoding(bytes: &[u8]) -> String {
    bytes.iter().map(|&b| pdf_doc_encoding_char(b)).collect()
}

pub(crate) fn decode_utf16_be(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&[hi, lo]| u16::from_be_bytes([hi, lo]))
        .collect();
    String::from_utf16_lossy(&units)
}

pub(crate) fn decode_utf16_le(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&[lo, hi]| u16::from_le_bytes([lo, hi]))
        .collect();
    String::from_utf16_lossy(&units)
}

pub(crate) fn parse_literal_bytes(inner: &str) -> Vec<u8> {
    let raw = inner
        .chars()
        .map(|c| (c as u32 & 0xff) as u8)
        .collect::<Vec<_>>();
    let mut out = Vec::with_capacity(raw.len());
    let mut i = 0usize;
    while i < raw.len() {
        if raw[i] == b'\\' && i + 1 < raw.len() {
            let next = raw[i + 1];
            if next == b'\n' || next == b'\r' {
                i += if next == b'\r' && raw.get(i + 2) == Some(&b'\n') {
                    3
                } else {
                    2
                };
                continue;
            }
            if (b'0'..=b'7').contains(&next) {
                let mut val = u32::from(next - b'0');
                let mut count = 1usize;
                while count < 3
                    && let Some(&d) = raw.get(i + 1 + count)
                    && (b'0'..=b'7').contains(&d)
                {
                    val = val * 8 + u32::from(d - b'0');
                    count += 1;
                }
                out.push((val & 0xff) as u8);
                i += 1 + count;
                continue;
            }
            let mapped = match next {
                b'n' => 10,
                b'r' => 13,
                b't' => 9,
                b'b' => 8,
                b'f' => 12,
                other => other,
            };
            out.push(mapped);
            i += 2;
            continue;
        }
        out.push(raw[i]);
        i += 1;
    }
    out
}

pub(crate) fn parse_hex_bytes(inner: &str) -> Vec<u8> {
    let compact: Vec<u8> = inner.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    let mut out = Vec::with_capacity(compact.len().div_ceil(2));
    for chunk in compact.chunks(2) {
        let hi = chunk[0];
        let lo = *chunk.get(1).unwrap_or(&b'0');
        let hex = [hi, lo];
        if let Ok(s) = std::str::from_utf8(&hex)
            && let Ok(v) = u8::from_str_radix(s, 16)
        {
            out.push(v);
        }
    }
    out
}

pub(crate) fn decode_pdf_metadata_string(raw: &str) -> String {
    let trimmed = raw.trim();
    let is_hex = trimmed.starts_with('<') && !trimmed.starts_with("<<") && trimmed.ends_with('>');
    let is_lit = trimmed.starts_with('(') && trimmed.ends_with(')');
    if !is_hex && !is_lit {
        return trimmed.to_string();
    }
    let inner = &trimmed[1..trimmed.len() - 1];
    let bytes = if is_hex {
        parse_hex_bytes(inner)
    } else {
        parse_literal_bytes(inner)
    };
    if bytes.starts_with(&[0xfe, 0xff]) {
        return decode_utf16_be(&bytes[2..]);
    }
    if bytes.starts_with(&[0xff, 0xfe]) {
        return decode_utf16_le(&bytes[2..]);
    }
    if bytes.starts_with(&[0xef, 0xbb, 0xbf]) {
        return std::str::from_utf8(&bytes[3..]).map_or_else(
            |_| decode_pdf_doc_encoding(&bytes[3..]),
            ToString::to_string,
        );
    }
    if bytes.iter().any(|&b| b >= 0x80)
        && let Ok(s) = std::str::from_utf8(&bytes)
    {
        return s.to_string();
    }
    if is_hex && bytes.len() >= 4 && bytes.len().is_multiple_of(2) && bytes.contains(&0) {
        return decode_utf16_be(&bytes);
    }
    decode_pdf_doc_encoding(&bytes)
}

/// Encodes printable ASCII as `(...)` and non-ASCII strings as `<FEFF...>` UTF-16BE hex.
#[cfg(test)]
pub(crate) fn encode_pdf_unicode_string(value: &str) -> String {
    if value.bytes().all(|b| (0x20..=0x7e).contains(&b)) && value.is_ascii() {
        let escaped = value
            .replace('\\', "\\\\")
            .replace('(', "\\(")
            .replace(')', "\\)");
        return format!("({escaped})");
    }
    let mut hex = String::from("FEFF");
    for unit in value.encode_utf16() {
        let _ = write!(hex, "{unit:04X}");
    }
    format!("<{hex}>")
}

fn is_hangul(ch: char) -> bool {
    ('\u{AC00}'..='\u{D7A3}').contains(&ch)
}

fn is_unspaced_script(ch: char) -> bool {
    matches!(
        ch,
        '\u{3040}'..='\u{30FF}'
            | '\u{3400}'..='\u{4DBF}'
            | '\u{4E00}'..='\u{9FFF}'
            | '\u{F900}'..='\u{FAFF}'
            | '\u{0E00}'..='\u{0EFF}'
            | '\u{1000}'..='\u{109F}'
            | '\u{1780}'..='\u{17FF}'
    )
}

fn is_ascii_word_char(ch: Option<char>) -> bool {
    ch.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn starts_with_korean_particle(after: &[char]) -> bool {
    let tail: String = after.iter().take(4).collect();
    for p in KOREAN_PARTICLES {
        if let Some(rest) = tail.strip_prefix(p)
            && rest.chars().next().is_none_or(|c| !is_hangul(c))
        {
            return true;
        }
    }
    false
}

fn is_valid_boundary(chars: &[char], idx: usize, token: &[char]) -> bool {
    let prev = idx.checked_sub(1).and_then(|i| chars.get(i).copied());
    let after = &chars[idx + token.len()..];
    let next = after.first().copied();
    let non_ascii = token.iter().any(|c| *c as u32 > 0x7f);
    if !non_ascii {
        let has_at = token.contains(&'@');
        let mailto_prefix = has_at
            && idx >= 7
            && chars[idx - 7..idx]
                .iter()
                .collect::<String>()
                .eq_ignore_ascii_case("mailto:");
        let start_ok = !is_ascii_word_char(token.first().copied())
            || !is_ascii_word_char(prev)
            || mailto_prefix;
        let end_ok = !is_ascii_word_char(token.last().copied()) || !is_ascii_word_char(next);
        return start_ok && end_ok;
    }
    if token.len() == 1 {
        return prev.is_none_or(|c| !c.is_alphanumeric())
            && next.is_none_or(|c| !c.is_alphanumeric());
    }
    if token.len() == 2 && token.iter().all(|&c| is_hangul(c)) {
        let prev_ok = prev.is_none_or(|c| !is_hangul(c));
        let next_ok = next.is_none_or(|c| !is_hangul(c)) || starts_with_korean_particle(after);
        return prev_ok && next_ok;
    }
    if token.len() >= 3 && token.iter().all(|&c| is_hangul(c)) {
        return prev.is_none_or(|c| !is_hangul(c));
    }
    if token.len() >= 2 && token.iter().any(|&c| is_unspaced_script(c)) {
        let start_ok = token.first().is_none_or(|&c| {
            is_unspaced_script(c)
                || !c.is_alphanumeric()
                || prev.is_none_or(|p| !p.is_alphanumeric())
        });
        let end_ok = token.last().is_none_or(|&c| {
            is_unspaced_script(c)
                || !c.is_alphanumeric()
                || next.is_none_or(|n| !n.is_alphanumeric())
        });
        return start_ok && end_ok;
    }
    let start_ok = token
        .first()
        .is_none_or(|c| !c.is_alphanumeric() || prev.is_none_or(|p| !p.is_alphanumeric()));
    let end_ok = token
        .last()
        .is_none_or(|c| !c.is_alphanumeric() || next.is_none_or(|n| !n.is_alphanumeric()));
    start_ok && end_ok
}

fn lower_chars_1to1(s: &str) -> Vec<char> {
    s.chars()
        .map(|c| c.to_lowercase().next().unwrap_or(c))
        .collect()
}

pub(crate) fn find_token_spans_with_boundary(text: &str, token: &str) -> Vec<(usize, usize)> {
    let clean = token.trim();
    let non_ascii = clean.chars().any(|c| c as u32 > 0x7f);
    let min_len = if non_ascii { 1 } else { 2 };
    let tok_chars: Vec<char> = clean.chars().collect();
    let chars: Vec<char> = text.chars().collect();
    if tok_chars.len() < min_len || chars.len() < tok_chars.len() {
        return Vec::new();
    }
    let lower_text = lower_chars_1to1(text);
    let lower_tok = lower_chars_1to1(clean);
    let has_at = tok_chars.contains(&'@');
    let mut spans = Vec::new();
    let mut from = 0usize;
    while from + lower_tok.len() <= lower_text.len() {
        if lower_text[from..from + lower_tok.len()] == lower_tok[..]
            && is_valid_boundary(&chars, from, &tok_chars)
        {
            let mailto = has_at
                && from >= 7
                && chars[from - 7..from]
                    .iter()
                    .collect::<String>()
                    .eq_ignore_ascii_case("mailto:");
            let start = if mailto { from - 7 } else { from };
            let end = from + lower_tok.len();
            spans.push((start, end));
            from = end;
        } else {
            from += 1;
        }
    }
    spans
}

fn collapse_whitespace_trim(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut ws_run = 0usize;
    for ch in s.chars() {
        if ch.is_whitespace() {
            ws_run += 1;
            if ws_run == 1 {
                out.push(ch);
            }
        } else {
            ws_run = 0;
            out.push(ch);
        }
    }
    out.trim().to_string()
}

pub(crate) fn scrub_redacted_tokens_from_text(
    text: &str,
    tokens: &[String],
) -> (String, Vec<String>) {
    let mut seen = BTreeSet::new();
    let mut ordered: Vec<String> = Vec::new();
    for t in tokens {
        let c = t.trim();
        if !c.is_empty() && seen.insert(c.to_string()) {
            ordered.push(c.to_string());
        }
    }
    ordered.sort_by_key(|a| std::cmp::Reverse(a.chars().count()));
    let mut all_spans = Vec::new();
    let mut matched = Vec::new();
    for token in &ordered {
        let spans = find_token_spans_with_boundary(text, token);
        if !spans.is_empty() {
            matched.push(token.clone());
            all_spans.extend(spans);
        }
    }
    if all_spans.is_empty() {
        return (text.to_string(), Vec::new());
    }
    all_spans.sort_by_key(|&(s, e)| (s, std::cmp::Reverse(e)));
    let mut merged: Vec<(usize, usize)> = Vec::new();
    for (s, e) in all_spans {
        if let Some(last) = merged.last_mut()
            && s <= last.1
        {
            last.1 = last.1.max(e);
        } else {
            merged.push((s, e));
        }
    }
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut cur = 0usize;
    for (s, e) in merged {
        for &c in &chars[cur..s] {
            out.push(c);
        }
        cur = e;
    }
    for &c in &chars[cur..] {
        out.push(c);
    }
    (collapse_whitespace_trim(&out), matched)
}
