//! Elapsed times such as `[h]:mm:ss.0`, and ISO 8601 date cells (#706, #1458).

use std::fmt::Write as _;

use crate::xlsx::numfmt_date::DateToken;
use crate::xlsx::numfmt_locale::NumberOutput;
use crate::xlsx::numfmt_round::{civil_from_days, days_from_civil};

/// Whether a section counts hours, minutes or seconds past their usual limit.
pub(crate) fn has_elapsed_token(tokens: &[DateToken<'_>]) -> bool {
    tokens
        .iter()
        .any(|token| matches!(token, DateToken::Elapsed(..)))
}

fn shows(tokens: &[DateToken<'_>], unit: u8) -> bool {
    tokens
        .iter()
        .any(|t| matches!(t, DateToken::Code(u, _) | DateToken::Elapsed(u, _) if *u == unit))
}

/// Whole seconds and the shown fraction, rounded to the smallest part the format has.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn elapsed_parts(seconds: f64, tokens: &[DateToken<'_>]) -> (u64, u64) {
    let digits = tokens.iter().find_map(|t| match t {
        DateToken::Fraction(digits) => Some(*digits),
        _ => None,
    });
    if let Some(digits) = digits {
        let scale = 10_u64.pow(u32::try_from(digits).unwrap_or(3));
        let total = (seconds * [1.0, 10.0, 100.0, 1000.0][digits]).round() as u64;
        return (total / scale, total % scale);
    }
    let unit: u32 = if shows(tokens, b's') {
        1
    } else if shows(tokens, b'm') {
        60
    } else {
        3600
    };
    (
        (seconds / f64::from(unit)).round() as u64 * u64::from(unit),
        0,
    )
}

pub(crate) fn format_elapsed_time(
    serial: f64,
    tokens: &[DateToken<'_>],
    ideographic: bool,
) -> String {
    let (seconds, fraction) = elapsed_parts(serial * 86_400.0, tokens);
    let mut out = NumberOutput::new(ideographic);
    for token in tokens {
        let (value, width) = match token {
            DateToken::Lit(text) => {
                out.literal(text);
                continue;
            }
            DateToken::Fraction(digits) => {
                out.number().push('.');
                (fraction, *digits)
            }
            DateToken::Elapsed(b'h', len) => (seconds / 3600, *len),
            DateToken::Elapsed(b'm', len) => (seconds / 60, *len),
            DateToken::Elapsed(_, len) => (seconds, *len),
            DateToken::Code(b'h', len) => (seconds / 3600 % 24, (*len).min(2)),
            DateToken::Code(b'm', len) => (seconds / 60 % 60, (*len).min(2)),
            DateToken::Code(b's', len) => (seconds % 60, (*len).min(2)),
            DateToken::Code(letter, len) => {
                out.number()
                    .extend(std::iter::repeat_n(char::from(*letter), *len));
                continue;
            }
            DateToken::AmPm(_) => continue,
        };
        let _ = write!(out.number(), "{value:0width$}");
    }
    out.finish()
}

fn two_digits(text: &str, separator: Option<char>) -> Option<(u32, &str)> {
    let text = match separator {
        Some(ch) => text.strip_prefix(ch)?,
        None => text,
    };
    let digits = text.get(..2)?;
    digits
        .bytes()
        .all(|b| b.is_ascii_digit())
        .then(|| Some((digits.parse().ok()?, &text[2..])))?
}

fn parse_offset_ms(text: &str) -> Option<i64> {
    if matches!(text, "" | "Z" | "z") {
        return Some(0);
    }
    let sign = match text.as_bytes().first()? {
        b'+' => 1,
        b'-' => -1,
        _ => return None,
    };
    let (hour, rest) = two_digits(&text[1..], None)?;
    let (minute, rest) = two_digits(rest, Some(':'))?;
    // Validate extended offsets using the XML Schema dateTime range.
    if !rest.is_empty() || hour > 14 || minute > 59 || (hour == 14 && minute != 0) {
        return None;
    }
    Some(sign * i64::from((hour * 60 + minute) * 60_000))
}

/// UTC milliseconds relative to the date's midnight, after any explicit offset.
fn parse_time_ms(text: &str) -> Option<i64> {
    let (hour, rest) = two_digits(text, None)?;
    let (minute, mut rest) = two_digits(rest, Some(':'))?;
    if hour >= 24 || minute >= 60 {
        return None;
    }
    let mut ms = (hour * 60 + minute) * 60_000;
    if let Some((second, after)) = two_digits(rest, Some(':')) {
        if second >= 60 {
            return None;
        }
        ms += second * 1_000;
        rest = after;
        if let Some(fraction) = after.strip_prefix('.') {
            let digits = fraction.bytes().take_while(u8::is_ascii_digit).count();
            if digits == 0 {
                return None;
            }
            let shown = &fraction[..digits.min(3)];
            ms += format!("{shown:0<3}").parse::<u32>().ok()?;
            rest = &fraction[digits..];
        }
    }
    Some(i64::from(ms) - parse_offset_ms(rest)?)
}

/// Parses an ISO 8601 date cell (`t="d"`) into an Excel serial number (#1458).
/// Explicit offsets are converted to UTC. Without an offset, the stated fields are retained.
#[must_use]
#[allow(clippy::cast_precision_loss)]
pub fn parse_iso_date_to_serial(raw: &str, date1904: bool) -> Option<f64> {
    const DAY_MS: i64 = 86_400_000;
    let text = raw.trim();
    let year = text.get(..4)?;
    if !year.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let year = year.parse().ok()?;
    let (month, rest) = two_digits(&text[4..], Some('-'))?;
    let (day, rest) = two_digits(rest, Some('-'))?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let days = days_from_civil(year, month, day);
    if civil_from_days(days) != (year, month, day) {
        return None;
    }
    let ms = match rest.strip_prefix(['T', 't', ' ']) {
        Some(time) => parse_time_ms(time)?,
        None if rest.is_empty() => 0,
        None => return None,
    };
    // Resolve the UTC date before applying Excel's fictitious leap day.
    let days = days + ms.div_euclid(DAY_MS);
    let since = if date1904 {
        days - days_from_civil(1904, 1, 1)
    } else {
        let days = days - days_from_civil(1899, 12, 31);
        if days >= 60 { days + 1 } else { days }
    };
    Some(since as f64 + ms.rem_euclid(DAY_MS) as f64 / DAY_MS as f64)
}

#[cfg(test)]
mod tests {
    use super::parse_iso_date_to_serial;

    #[test]
    fn date_cell_rejects_invalid_calendar_fields() {
        for date1904 in [false, true] {
            for text in [
                "2023-02-29",
                "1900-02-29",
                "2100-02-29",
                "2024-04-31",
                "2024-01-01T24:00:00",
                "2024-01-01T23:60:00",
                "2024-01-01T23:59:60",
            ] {
                assert_eq!(parse_iso_date_to_serial(text, date1904), None, "{text}");
            }
        }
    }

    #[test]
    fn date_cell_preserves_leap_days_times_and_excel_epochs() {
        assert_eq!(
            parse_iso_date_to_serial("1900-02-28T12:00", false),
            Some(59.5)
        );
        assert_eq!(parse_iso_date_to_serial("1900-03-01", false), Some(61.0));
        assert_eq!(parse_iso_date_to_serial("1904-01-01", true), Some(0.0));
        for (date1904, expected) in [(false, 45_351.5), (true, 43_889.5)] {
            assert_eq!(
                parse_iso_date_to_serial("2024-02-29T12:00:00Z", date1904),
                Some(expected)
            );
        }
    }
}
