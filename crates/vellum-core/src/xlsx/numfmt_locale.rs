//! `[DBNum1]` ideographic numbers and Japanese eras of a number format (#2403).

use std::borrow::Cow;
use std::fmt::Write as _;

const DIGITS: [char; 10] = ['〇', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
const UNITS: [&str; 6] = ["", "万", "億", "兆", "京", "垓"];
const PLACES: [&str; 4] = ["", "十", "百", "千"];

fn has_db_num1(section: &str) -> bool {
    section.to_ascii_lowercase().contains("[dbnum1]")
}

fn digit(b: u8) -> char {
    DIGITS[usize::from(b.wrapping_sub(b'0')).min(9)]
}

fn group_text(group: &[u8]) -> String {
    let mut out = String::new();
    for (i, &b) in group.iter().enumerate() {
        let pos = group.len() - i - 1;
        if b == b'0' {
            continue;
        }
        if b != b'1' || pos == 0 {
            out.push(digit(b));
        }
        out.push_str(PLACES[pos.min(3)]);
    }
    out
}

fn ideographs(raw: &str) -> String {
    let plain = raw.replace(',', "");
    let (integer, fraction) = plain.split_once('.').unwrap_or((&plain, ""));
    if integer.len() > UNITS.len() * 4 {
        return raw.to_string();
    }
    let mut out = String::new();
    for (unit, group) in integer.as_bytes().rchunks(4).enumerate() {
        let text = group_text(group);
        if !text.is_empty() {
            out = format!("{text}{}{out}", UNITS[unit]);
        }
    }
    if out.is_empty() {
        out.push(DIGITS[0]);
    }
    if !fraction.is_empty() {
        out.push('.');
        out.extend(fraction.bytes().map(digit));
    }
    out
}

fn digits_end(bytes: &[u8], from: usize) -> usize {
    from + bytes[from..]
        .iter()
        .take_while(|b| b.is_ascii_digit())
        .count()
}

/// End of a number such as `1,234.5` that starts at `from`.
fn number_end(bytes: &[u8], from: usize) -> usize {
    let mut end = digits_end(bytes, from);
    while bytes.get(end) == Some(&b',')
        && bytes.len() >= end + 4
        && bytes[end + 1..end + 4].iter().all(u8::is_ascii_digit)
    {
        end += 4;
    }
    if bytes.get(end) == Some(&b'.') {
        let fraction = digits_end(bytes, end + 1);
        if fraction > end + 1 {
            end = fraction;
        }
    }
    end
}

/// Spells the numbers of a displayed value with ideographs when the section says `[DBNum1]`.
pub(crate) fn db_number(section: &str, text: String) -> String {
    if !has_db_num1(section) {
        return text;
    }
    let bytes = text.as_bytes();
    let mut out = String::new();
    let mut i = 0;
    while i < text.len() {
        if bytes[i].is_ascii_digit() {
            let end = number_end(bytes, i);
            out.push_str(&ideographs(&text[i..end]));
            i = end;
        } else {
            let width = text[i..].chars().next().map_or(1, char::len_utf8);
            out.push_str(&text[i..i + width]);
            i += width;
        }
    }
    out
}

fn only_brackets(section: &str) -> bool {
    let mut rest = section;
    while let Some(inner) = rest.strip_prefix('[') {
        match inner.find(']') {
            Some(end) if end > 0 => rest = &inner[end + 1..],
            _ => return false,
        }
    }
    rest.is_empty() && !section.is_empty()
}

/// `[DBNum1]G/標準` and a bare `[DBNum1]` both mean General.
pub(crate) fn normalize_locale_mask(section: &str) -> Cow<'_, str> {
    if !has_db_num1(section) {
        return Cow::Borrowed(section);
    }
    let mut out = section
        .replacen("G/標準", "General", 1)
        .replacen("g/標準", "General", 1);
    if only_brackets(&out) {
        out.push_str("General");
    }
    Cow::Owned(out)
}

/// First day, long name and letter of each era, newest first.
const ERAS: [((i64, u32, u32), &str, char); 5] = [
    ((2019, 5, 1), "令和", 'R'),
    ((1989, 1, 8), "平成", 'H'),
    ((1926, 12, 25), "昭和", 'S'),
    ((1912, 7, 30), "大正", 'T'),
    ((1868, 10, 23), "明治", 'M'),
];

/// The `g`, `gg`, `ggg` name or the `e` year of a date; a calendar without eras shows the full year.
pub(crate) fn era_token(token: &str, date: (i64, u32, u32), japanese: bool) -> String {
    let era = ERAS.iter().find(|era| date >= era.0).filter(|_| japanese);
    let mut out = String::new();
    match (token.starts_with('e'), era) {
        (true, None) => {
            let _ = write!(out, "{}", date.0);
        }
        (true, Some((first, ..))) => {
            let _ = write!(out, "{:0width$}", date.0 - first.0 + 1, width = token.len());
        }
        (false, None) => {}
        (false, Some((_, name, letter))) => match token.len() {
            1 => out.push(*letter),
            2 => out.extend(name.chars().next()),
            _ => out.push_str(name),
        },
    }
    out
}
