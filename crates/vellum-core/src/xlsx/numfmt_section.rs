//! Sections, conditions, literals and the `*x` fill of an Excel number format (#706, #716, #2505).

/// Where a number format's `*x` sits in the displayed text (UTF-16), and the character to repeat.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct XlsxFillText {
    pub at: usize,
    pub ch: String,
}

const MARK: char = '\u{E000}';

/// What a reader steps over in one go: quoted text, an escape, brackets, a `_x` gap or a `*x` fill.
pub(crate) enum Literal<'a> {
    Quoted(&'a str),
    Escaped(&'a str),
    Bracket(&'a str),
    Gap,
    Fill,
}

/// Reads the literal at the start of `rest`, with its length in bytes.
pub(crate) fn read_literal(rest: &str) -> Option<(Literal<'_>, usize)> {
    let enclosed = |close: char| match rest[1..].find(close) {
        Some(end) => (&rest[1..=end], end + 2),
        None => (&rest[1..], rest.len()),
    };
    let next_len = || rest[1..].chars().next().map_or(0, char::len_utf8);
    Some(match rest.as_bytes().first()? {
        b'"' => {
            let (text, len) = enclosed('"');
            (Literal::Quoted(text), len)
        }
        b'[' => {
            let (text, len) = enclosed(']');
            (Literal::Bracket(text), len)
        }
        b'\\' => (Literal::Escaped(&rest[1..=next_len()]), 1 + next_len()),
        b'_' => (Literal::Gap, 1 + next_len()),
        b'*' => (Literal::Fill, 1 + next_len()),
        _ => return None,
    })
}

/// The currency of `[$₩-412]`, and nothing for any other bracket.
fn bracket_currency(inner: &str) -> &str {
    inner
        .strip_prefix('$')
        .and_then(|rest| rest.split('-').next())
        .unwrap_or("")
}

fn literal_text<'a>(literal: &Literal<'a>) -> &'a str {
    match literal {
        Literal::Quoted(text) | Literal::Escaped(text) => text,
        Literal::Bracket(inner) => bracket_currency(inner),
        Literal::Gap | Literal::Fill => "",
    }
}

/// Reads the text one step of a section shows, with its length in bytes.
pub(crate) fn read_affix(rest: &str) -> (&str, usize) {
    if let Some((literal, len)) = read_literal(rest) {
        return (literal_text(&literal), len);
    }
    let len = rest.chars().next().map_or(1, char::len_utf8);
    (
        if rest.starts_with('@') {
            ""
        } else {
            &rest[..len]
        },
        len,
    )
}

/// The literal text of a section, or of the part before or after its digits.
pub(crate) fn affix_text(section: &str) -> String {
    let mut out = String::new();
    let mut i = 0;
    while i < section.len() {
        let (text, len) = read_affix(&section[i..]);
        out.push_str(text);
        i += len;
    }
    out
}

pub(crate) fn strip_directives(section: &str) -> String {
    let mut out = String::with_capacity(section.len());
    let mut i = 0;
    while i < section.len() {
        if let Some((_, len)) = read_literal(&section[i..]) {
            i += len;
        } else {
            let len = section[i..].chars().next().map_or(1, char::len_utf8);
            out.push_str(&section[i..i + len]);
            i += len;
        }
    }
    out
}

fn is_word(b: Option<&u8>) -> bool {
    b.is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_')
}

/// Whether `rest` starts with the word `General`.
fn starts_with_general(rest: &str) -> bool {
    rest.get(..7)
        .is_some_and(|word| word.eq_ignore_ascii_case("general"))
        && !is_word(rest.as_bytes().get(7))
}

pub(crate) fn has_general(stripped: &str) -> bool {
    (0..stripped.len()).any(|i| {
        stripped.is_char_boundary(i)
            && starts_with_general(&stripped[i..])
            && (i == 0 || !is_word(stripped.as_bytes().get(i - 1)))
    })
}

/// Fills in `@` and `General`, and keeps every literal around them.
pub(crate) fn general_or_at(section: &str, at_text: &str, sign: &str, general: &str) -> String {
    let mut out = sign.to_string();
    let mut i = 0;
    while i < section.len() {
        let rest = &section[i..];
        if rest.starts_with('@') {
            out.push_str(at_text);
            i += 1;
        } else if starts_with_general(rest) {
            out.push_str(general);
            i += 7;
        } else {
            let (text, len) = read_affix(rest);
            out.push_str(text);
            i += len;
        }
    }
    out
}

/// Stands a marker in for the first `*x` of a section, as literal text every reader keeps.
pub(crate) fn mark_fill(section: &str) -> String {
    let mut i = 0;
    while let Some(rel) = section[i..].find(['"', '[', '\\', '_', '*']) {
        i += rel;
        let Some((literal, len)) = read_literal(&section[i..]) else {
            break;
        };
        if matches!(literal, Literal::Fill) && len > 1 {
            let (before, rest) = (&section[..i], &section[i + len..]);
            return format!("{before}\"{MARK}\"\\{}{rest}", &section[i + 1..i + len]);
        }
        i += len;
    }
    section.to_string()
}

/// Takes the marker back out of the formatted text.
pub(crate) fn take_fill(text: String) -> (String, Option<XlsxFillText>) {
    let Some((before, after)) = text.split_once(MARK) else {
        return (text, None);
    };
    let Some(ch) = after.chars().next() else {
        return (before.to_string(), None);
    };
    let fill = XlsxFillText {
        at: before.encode_utf16().count(),
        ch: ch.to_string(),
    };
    (format!("{before}{}", &after[ch.len_utf8()..]), Some(fill))
}

pub(crate) fn split_sections(code: &str) -> Vec<&str> {
    let mut sections = Vec::new();
    let mut start = 0;
    let mut i = 0;
    while let Some(ch) = code[i..].chars().next() {
        if ch == ';' {
            sections.push(&code[start..i]);
            i += 1;
            start = i;
        } else if let Some((_, len)) = read_literal(&code[i..]) {
            i += len;
        } else {
            i += ch.len_utf8();
        }
    }
    sections.push(&code[start..]);
    sections
}

/// A bracketed condition such as `[>=100]`.
#[derive(Clone, Copy)]
struct Condition<'a> {
    op: &'a str,
    target: f64,
}

impl Condition<'_> {
    #[allow(clippy::float_cmp)]
    fn admits(self, num: f64) -> bool {
        match self.op {
            "<" => num < self.target,
            "<=" => num <= self.target,
            ">" => num > self.target,
            ">=" => num >= self.target,
            "=" => num == self.target,
            _ => num != self.target,
        }
    }

    fn admits_only_negatives(self) -> bool {
        (self.op == "<" && self.target <= 0.0) || (self.op == "<=" && self.target < 0.0)
    }
}

fn parse_condition(inner: &str) -> Option<Condition<'_>> {
    let split = inner.find(|c| !matches!(c, '<' | '>' | '='))?;
    let (op, number) = inner.split_at(split);
    let plain = number.strip_prefix('-').unwrap_or(number);
    let (int, frac) = plain.split_once('.').unwrap_or((plain, "0"));
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    (matches!(op, "<" | "<=" | ">" | ">=" | "=" | "<>") && digits(int) && digits(frac))
        .then(|| number.parse().ok().map(|target| Condition { op, target }))?
}

/// The brackets a section starts with, and what follows them.
fn leading_brackets(section: &str) -> (Vec<&str>, &str) {
    let mut out = Vec::new();
    let mut rest = section.trim_start();
    while let Some(inner) = rest.strip_prefix('[')
        && let Some(end) = inner.find(']')
    {
        out.push(&inner[..end]);
        rest = inner[end + 1..].trim_start();
    }
    (out, rest)
}

fn condition(section: &str) -> Option<Condition<'_>> {
    leading_brackets(section)
        .0
        .into_iter()
        .find_map(parse_condition)
}

/// The section a number uses, and whether that section already shows the minus sign.
pub(crate) fn pick_section<'a>(sections: &[&'a str], num: f64) -> (&'a str, bool) {
    let conditions: Vec<_> = sections.iter().map(|s| condition(s)).collect();
    let role = if num < 0.0 && sections.len() >= 2 {
        1
    } else if num == 0.0 && sections.len() >= 3 {
        2
    } else {
        0
    };
    if conditions.iter().all(Option::is_none) {
        return (sections[role], role != 0);
    }
    if let Some(i) = conditions
        .iter()
        .position(|c| c.is_some_and(|c| c.admits(num)))
    {
        // The second section is the negative one, so `[>0]▲0;[<0]▼0;0` needs no extra sign.
        let negative = i == 1 && conditions[i].is_some_and(Condition::admits_only_negatives);
        let signed = leading_brackets(sections[i]).1.starts_with(['-', '(']);
        return (sections[i], signed || negative);
    }
    // Sections without a condition keep their usual positive/negative/zero role when they can.
    let usual = if num < 0.0 { 1 } else { role };
    let free = |i: usize| conditions.get(i).is_some_and(Option::is_none);
    let index = if free(usual) {
        Some(usual)
    } else {
        (0..sections.len()).find(|&i| free(i))
    };
    let first_takes_positives =
        conditions[0].is_some_and(|c| matches!(c.op, ">" | ">=") && c.target == 0.0);
    match index {
        Some(i) => (sections[i], num < 0.0 && first_takes_positives),
        None => ("", true),
    }
}
