fn unescape_pdf_literal(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            match chars.next() {
                Some('n') => out.push('\n'),
                Some('r') => out.push('\r'),
                Some('t') => out.push('\t'),
                Some('b') => out.push('\x08'),
                Some('f') => out.push('\x0c'),
                Some(other) => out.push(other),
                None => break,
            }
        } else {
            out.push(ch);
        }
    }
    out
}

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

fn parse_literal_string(input: &str, start: usize) -> Option<(String, usize)> {
    let bytes = input.as_bytes();
    if bytes.get(start).copied() != Some(b'(') {
        return None;
    }
    let mut i = start + 1;
    let mut depth = 1usize;
    let mut escaped = false;
    while i < bytes.len() {
        let b = bytes[i];
        if escaped {
            escaped = false;
        } else if b == b'\\' {
            escaped = true;
        } else if b == b'(' {
            depth += 1;
        } else if b == b')' {
            depth -= 1;
            if depth == 0 {
                let raw = &input[start + 1..i];
                return Some((raw.to_string(), i + 1));
            }
        }
        i += 1;
    }
    None
}

fn rewrite_text_block(block: &str, target: &str) -> (String, usize) {
    let mut out = String::with_capacity(block.len());
    let mut replacements = 0usize;
    let mut i = 0;
    let bytes = block.as_bytes();

    while i < bytes.len() {
        if bytes[i] == b'('
            && let Some((raw, end)) = parse_literal_string(block, i)
        {
            let decoded = unescape_pdf_literal(&raw);
            let count = decoded.matches(target).count();
            if count > 0 {
                replacements += count;
                let redacted = decoded.replace(target, "");
                out.push('(');
                out.push_str(&escape_pdf_literal(&redacted));
                out.push(')');
            } else {
                out.push_str(&block[i..end]);
            }
            i = end;
            continue;
        }
        let ch_len = block[i..].chars().next().map_or(1, char::len_utf8);
        out.push_str(&block[i..i + ch_len]);
        i += ch_len;
    }

    (out, replacements)
}

fn find_end_text_operator(input: &str) -> Option<usize> {
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'('
            && let Some((_, end)) = parse_literal_string(input, i)
        {
            i = end;
            continue;
        }
        if input[i..].starts_with("ET") {
            let before_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
            let after_idx = i + 2;
            let after_ok = after_idx == bytes.len() || !bytes[after_idx].is_ascii_alphanumeric();
            if before_ok && after_ok {
                return Some(i);
            }
        }
        let ch_len = input[i..].chars().next().map_or(1, char::len_utf8);
        i += ch_len;
    }
    None
}

/// Selectively removes occurrences of `target` from literal PDF strings inside `BT ... ET` blocks
/// (`(...) Tj` and `[...] TJ`) while leaving surrounding text and non-text operators intact.
#[must_use]
pub fn redact_content_stream_text(stream: &str, target: &str) -> (String, usize) {
    if target.is_empty() {
        return (stream.to_string(), 0);
    }
    let mut out = String::with_capacity(stream.len());
    let mut total_replacements = 0usize;
    let mut rest = stream;

    while let Some(bt_pos) = rest.find("BT") {
        let before_ok = bt_pos == 0 || !rest.as_bytes()[bt_pos - 1].is_ascii_alphanumeric();
        let after_idx = bt_pos + 2;
        let after_ok =
            after_idx == rest.len() || !rest.as_bytes()[after_idx].is_ascii_alphanumeric();
        if !(before_ok && after_ok) {
            out.push_str(&rest[..after_idx]);
            rest = &rest[after_idx..];
            continue;
        }
        let Some(et_rel) = find_end_text_operator(&rest[after_idx..]) else {
            break;
        };
        let et_pos = after_idx + et_rel;
        let et_end = et_pos + 2;
        out.push_str(&rest[..after_idx]);
        let (rewritten, count) = rewrite_text_block(&rest[after_idx..et_pos], target);
        out.push_str(&rewritten);
        out.push_str("ET");
        total_replacements += count;
        rest = &rest[et_end..];
    }
    out.push_str(rest);
    (out, total_replacements)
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
}
