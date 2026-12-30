//! Excel 1900/1904 date serials and date/time number formats (#706, #3872).

use std::fmt::Write as _;

use crate::xlsx::numfmt_date_names::{
    DateNames, locale_tag, pick, resolve_date_names_with_fallback,
};
use crate::xlsx::numfmt_elapsed::{format_elapsed_time, has_elapsed_token};
use crate::xlsx::numfmt_locale::{NumberOutput, era_token, has_db_num1};
use crate::xlsx::numfmt_round::{civil_from_days, days_from_civil};
use crate::xlsx::numfmt_section::{Literal, read_literal};

/// The first serial after December 31, 9999, where Excel's dates end.
const END_OF_DATES: f64 = 2_958_466.0;
const OUT_OF_RANGE: &str = "####";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AmPm {
    Korean,
    Long { lower: bool },
    Short { lower: bool },
}

#[derive(Debug)]
pub(crate) enum DateToken<'a> {
    Lit(&'a str),
    /// A run of one letter, such as `yyyy`, in lower case.
    Code(u8, usize),
    /// `.0`, `.00` or `.000`, with the number of digits.
    Fraction(usize),
    /// `[h]`, `[mm]` or `[s]`.
    Elapsed(u8, usize),
    AmPm(AmPm),
}

fn am_pm_token(rest: &str) -> Option<(usize, AmPm)> {
    const KOREAN: &str = "오전/오후";
    if rest.starts_with(KOREAN) {
        return Some((KOREAN.len(), AmPm::Korean));
    }
    for (marker, short) in [("am/pm", false), ("a/p", true)] {
        if let Some(raw) = rest.get(..marker.len())
            && raw.eq_ignore_ascii_case(marker)
        {
            // Match the whole token irrespective of case. Only all-lowercase stays lowercase.
            let lower = raw == marker;
            let kind = if short {
                AmPm::Short { lower }
            } else {
                AmPm::Long { lower }
            };
            return Some((marker.len(), kind));
        }
    }
    None
}

/// The letter and length of `[h]`, `[mm]` and the like.
fn elapsed_unit(inner: &str) -> Option<DateToken<'_>> {
    let first = inner.bytes().next()?.to_ascii_lowercase();
    (matches!(first, b'h' | b'm' | b's') && inner.bytes().all(|b| b.eq_ignore_ascii_case(&first)))
        .then_some(DateToken::Elapsed(first, inner.len()))
}

pub(crate) fn tokenize(section: &str) -> Vec<DateToken<'_>> {
    let mut tokens = Vec::new();
    let mut i = 0;
    while i < section.len() {
        let rest = &section[i..];
        if let Some((literal, len)) = read_literal(rest) {
            i += len;
            match literal {
                Literal::Quoted(text) | Literal::Escaped(text) if !text.is_empty() => {
                    tokens.push(DateToken::Lit(text));
                }
                Literal::Gap => tokens.push(DateToken::Lit(" ")),
                Literal::Bracket(inner) if rest[..len].ends_with(']') => {
                    tokens.extend(elapsed_unit(inner));
                }
                _ => {}
            }
            continue;
        }
        if let Some((len, kind)) = am_pm_token(rest) {
            tokens.push(DateToken::AmPm(kind));
            i += len;
            continue;
        }
        let first = rest.as_bytes()[0];
        let lower = first.to_ascii_lowercase();
        let run = |from: usize, b: u8| {
            rest.bytes()
                .skip(from)
                .take_while(|c| c.eq_ignore_ascii_case(&b))
                .count()
        };
        if first == b'.' && run(1, b'0') > 0 {
            let digits = run(1, b'0');
            tokens.push(DateToken::Fraction(digits.min(3)));
            i += 1 + digits;
        } else if matches!(lower, b'y' | b'm' | b'd' | b'h' | b's' | b'a' | b'g' | b'e') {
            let len = run(0, lower);
            tokens.push(DateToken::Code(lower, len));
            i += len;
        } else {
            let len = rest.chars().next().map_or(1, char::len_utf8);
            tokens.push(DateToken::Lit(&rest[..len]));
            i += len;
        }
    }
    tokens
}

fn letters_end(bytes: &[u8], from: usize, letter: u8) -> usize {
    from + bytes[from..]
        .iter()
        .take_while(|b| b.eq_ignore_ascii_case(&letter))
        .count()
}

/// Whether one to four `e` that no other letter follows start at `from`.
fn is_era_year(bytes: &[u8], from: usize) -> bool {
    let end = letters_end(bytes, from, b'e');
    (1..=4).contains(&(end - from)) && !bytes.get(end).is_some_and(u8::is_ascii_alphabetic)
}

/// `e` years that come first, as in `ggge"年"`, before any digit or other letter.
fn starts_with_era(stripped: &str) -> bool {
    let bytes = stripped.as_bytes();
    let letters = bytes
        .iter()
        .position(|&b| matches!(b, b'#' | b'0' | b'?' | b'%') || b.is_ascii_alphabetic());
    letters.is_some_and(|at| {
        let year = letters_end(bytes, at, b'g');
        year - at <= 3 && is_era_year(bytes, year)
    })
}

fn has_era(codes: &str) -> bool {
    let bytes = codes.as_bytes();
    (0..bytes.len()).any(|i| {
        if !bytes[i].eq_ignore_ascii_case(&b'g')
            || (i > 0 && bytes[i - 1].is_ascii_alphabetic())
            || letters_end(bytes, i, b'g') - i > 3
        {
            return false;
        }
        let after = letters_end(bytes, i, b'g');
        bytes[after..]
            .iter()
            .position(u8::is_ascii_alphabetic)
            .is_some_and(|gap| is_era_year(bytes, after + gap))
    })
}

/// The section without `General` and without the `.0` of fractional seconds.
fn date_codes(stripped: &str) -> String {
    let lower = stripped.to_ascii_lowercase().replace("general", "");
    let mut out = String::with_capacity(lower.len());
    let mut rest = lower.as_str();
    while let Some(at) = rest.find(".0") {
        out.push_str(&rest[..at]);
        rest = rest[at + 1..].trim_start_matches('0');
    }
    out + rest
}

#[must_use]
pub fn is_date_or_time_format(num_fmt_id: u32, stripped: &str, section: &str) -> bool {
    if matches!(num_fmt_id, 14..=22 | 27..=36 | 45..=47 | 50..=58)
        || starts_with_era(stripped)
        || (section.contains('[') && has_elapsed_token(&tokenize(section)))
    {
        return true;
    }
    let codes = date_codes(stripped);
    if codes.contains("aaa") || codes.contains("오전/오후") {
        return true;
    }
    // `E+` and `E-` make a number scientific; any other `e` is the year of an era (#2898).
    if codes.contains(['#', '0', '?', '%']) || codes.contains("e+") || codes.contains("e-") {
        return false;
    }
    codes.contains(['y', 'm', 'd', 'h', 's']) || has_era(&codes)
}

fn is_minute_context(tokens: &[DateToken<'_>], idx: usize) -> bool {
    let code = |t: &DateToken<'_>| match t {
        DateToken::Lit(_) => None,
        DateToken::Code(b, _) => Some(*b),
        _ => Some(0),
    };
    tokens[..idx].iter().rev().find_map(code) == Some(b'h')
        || tokens[idx + 1..].iter().find_map(code) == Some(b's')
}

struct DateParts {
    year: i64,
    month: u32,
    /// Kept apart from the calendar: the 1900 system has a January 0 and a February 29.
    day: u32,
    weekday: usize,
    /// The day a calendar has, for the era.
    civil: (i64, u32, u32),
    hour: u32,
    minute: u32,
    second: u32,
    millis: u32,
}

fn number(out: &mut String, value: impl std::fmt::Display, len: usize) {
    let _ = write!(out, "{value:0width$}", width = len.min(2));
}

fn write_am_pm(out: &mut String, kind: AmPm, morning: bool, korean: bool) {
    let (label, lower) = match kind {
        AmPm::Korean => (if morning { "오전" } else { "오후" }, false),
        AmPm::Long { .. } if korean => (if morning { "오전" } else { "오후" }, false),
        AmPm::Long { lower } => (if morning { "AM" } else { "PM" }, lower),
        AmPm::Short { lower } => (if morning { "A" } else { "P" }, lower),
    };
    if lower {
        out.push_str(&label.to_ascii_lowercase());
    } else {
        out.push_str(label);
    }
}

/// How the locale prefix and the other codes of a format change its tokens.
struct Style {
    names: DateNames,
    korean: bool,
    japanese: bool,
    twelve_hours: bool,
}

fn write_month(out: &mut String, names: &DateNames, month: u32, len: usize) {
    let index = month as usize - 1;
    match len {
        1 | 2 => number(out, month, len),
        3 => out.push_str(pick(names.month_short, index)),
        4 => out.push_str(pick(names.month_long, index)),
        _ => out.extend(pick(names.month_long, index).chars().next()),
    }
}

fn write_code(out: &mut String, style: &Style, p: &DateParts, code: (u8, usize), minute: bool) {
    let len = code.1;
    match code.0 {
        b'y' if len <= 2 => number(out, p.year.rem_euclid(100), 2),
        b'y' => {
            let _ = write!(out, "{}", p.year);
        }
        b'm' if minute => number(out, p.minute, len),
        b'm' => write_month(out, &style.names, p.month, len),
        b'd' if len <= 2 => number(out, p.day, len),
        b'd' if len == 3 => out.push_str(pick(style.names.day_short, p.weekday)),
        b'd' => out.push_str(pick(style.names.day_long, p.weekday)),
        b'h' if style.twelve_hours => number(out, (p.hour + 11) % 12 + 1, len),
        b'h' => number(out, p.hour, len),
        b's' => number(out, p.second, len),
        b'a' if len == 3 || len == 4 => {
            out.push_str(style.names.east_asian_day(p.weekday, len == 4));
        }
        letter @ (b'e' | b'g') => {
            let token = char::from(letter).to_string().repeat(len);
            out.push_str(&era_token(&token, p.civil, style.japanese));
        }
        letter => out.extend(std::iter::repeat_n(char::from(letter), len)),
    }
}

/// Rounds to the smallest part of a second the format shows, so that rounding up carries into
/// seconds, minutes and the date (#2838). Times without seconds are cut off, as they are.
fn round_to_shown_seconds(serial: f64, tokens: &[DateToken<'_>]) -> f64 {
    let digits = tokens.iter().find_map(|t| match t {
        DateToken::Fraction(digits) => i32::try_from(*digits).ok(),
        _ => None,
    });
    let has_seconds = tokens.iter().any(|t| matches!(t, DateToken::Code(b's', _)));
    if digits.is_none() && !has_seconds {
        return serial;
    }
    let scale = 10_f64.powi(digits.unwrap_or(0));
    (serial * 86_400.0 * scale).round() / scale / 86_400.0
}

/// Resolves a non-negative serial. The 1900 system counts from the display-only "January 0"
/// (serial 0) and includes February 29, 1900 (serial 60); its weekdays run unbroken through both.
#[allow(clippy::cast_possible_truncation)]
fn resolve_serial(serial: f64, date1904: bool) -> DateParts {
    let total_ms = (serial * 86_400_000.0).round() as i64;
    let days = total_ms.div_euclid(86_400_000);
    let ms = u32::try_from(total_ms.rem_euclid(86_400_000)).unwrap_or(0);
    let real = if date1904 {
        days_from_civil(1904, 1, 1) + days
    } else {
        let day = match days {
            0 => 1,
            60.. => days - 1,
            _ => days,
        };
        days_from_civil(1899, 12, 31) + day
    };
    let civil = civil_from_days(real);
    let weekday = if date1904 { real + 4 } else { days + 6 };
    DateParts {
        year: civil.0,
        month: civil.1,
        day: match days {
            0 if !date1904 => 0,
            60 if !date1904 => 29,
            _ => civil.2,
        },
        weekday: usize::try_from(weekday.rem_euclid(7)).unwrap_or(0),
        civil,
        hour: ms / 3_600_000,
        minute: ms / 60_000 % 60,
        second: ms / 1_000 % 60,
        millis: ms % 1_000,
    }
}

/// Whether a format's locale prefix is the given language id or tag.
fn asks_for(code: &str, lcid: &str, tag: &str) -> bool {
    locale_tag(code).is_some_and(|found| {
        found.trim_start_matches('0').eq_ignore_ascii_case(lcid) || found.eq_ignore_ascii_case(tag)
    })
}

#[must_use]
pub fn format_excel_date_locale(
    serial: f64,
    section: &str,
    date1904: bool,
    fallback_locale: Option<&str>,
) -> String {
    if serial < 0.0 {
        // Excel has no negative dates or times in the 1900 system; the 1904 system signs them.
        return if date1904 {
            format!(
                "-{}",
                format_excel_date_locale(-serial, section, date1904, fallback_locale)
            )
        } else {
            OUT_OF_RANGE.to_string()
        };
    }
    if serial >= END_OF_DATES {
        return OUT_OF_RANGE.to_string();
    }
    let tokens = tokenize(section);
    let ideographic = has_db_num1(section);
    if has_elapsed_token(&tokens) {
        return format_elapsed_time(serial, &tokens, ideographic);
    }
    let parts = resolve_serial(round_to_shown_seconds(serial, &tokens), date1904);
    let style = Style {
        names: resolve_date_names_with_fallback(section, fallback_locale),
        korean: asks_for(section, "412", "ko-KR"),
        japanese: asks_for(section, "411", "ja-JP")
            || tokens.iter().any(|t| matches!(t, DateToken::Code(b'g', _))),
        twelve_hours: tokens.iter().any(|t| matches!(t, DateToken::AmPm(_))),
    };
    let mut out = NumberOutput::new(ideographic);
    for (idx, token) in tokens.iter().enumerate() {
        match token {
            DateToken::Lit(text) => out.literal(text),
            DateToken::AmPm(kind) => {
                write_am_pm(out.number(), *kind, parts.hour < 12, style.korean);
            }
            DateToken::Fraction(digits) => {
                let number = out.number();
                number.push('.');
                number.push_str(&format!("{:03}", parts.millis)[..*digits]);
            }
            DateToken::Elapsed(..) => {}
            DateToken::Code(letter, len) => {
                let minute = *letter == b'm' && is_minute_context(&tokens, idx);
                write_code(out.number(), &style, &parts, (*letter, *len), minute);
            }
        }
    }
    out.finish()
}

#[must_use]
pub fn format_excel_date(serial: f64, section: &str, date1904: bool) -> String {
    format_excel_date_locale(serial, section, date1904, None)
}
