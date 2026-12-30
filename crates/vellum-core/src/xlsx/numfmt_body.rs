//! Digits of a number format: decimals, scientific notation, fractions and digit masks (#706, #2402).

use std::borrow::Cow;
use std::ops::Range;

use crate::xlsx::numfmt_locale::{NumberOutput, db_number};
use crate::xlsx::numfmt_round::{round_decimal_half_up, to_exponential};
use crate::xlsx::numfmt_section::{affix_text, read_affix, read_literal};

fn is_placeholder(b: u8) -> bool {
    matches!(b, b'0' | b'#' | b'?')
}

/// The first and last digit placeholder of a section, outside its literals.
fn placeholder_bounds(section: &str) -> Option<(usize, usize)> {
    let mut bounds = None;
    let mut i = 0;
    while i < section.len() {
        if let Some((_, len)) = read_literal(&section[i..]) {
            i += len;
            continue;
        }
        if is_placeholder(section.as_bytes()[i]) {
            bounds = Some((bounds.map_or(i, |(first, _)| first), i));
        }
        i += section[i..].chars().next().map_or(1, char::len_utf8);
    }
    bounds
}

fn insert_commas(digits: &str) -> String {
    let mut out = String::with_capacity(digits.len() + digits.len() / 3);
    for (i, ch) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

/// Commas right after a placeholder that no placeholder follows; each divides by a thousand.
fn scale_commas(stripped: &str) -> Range<usize> {
    let bytes = stripped.as_bytes();
    for i in 0..bytes.len() {
        if !is_placeholder(bytes[i]) {
            continue;
        }
        let commas = bytes[i + 1..].iter().take_while(|&&b| b == b',').count();
        let next = bytes.get(i + 1 + commas);
        if commas > 0 && !next.is_some_and(|&b| is_placeholder(b)) {
            return i + 1..i + 1 + commas;
        }
    }
    0..0
}

/// Scale by two decimal places for each percent sign and by minus three for each scale comma.
fn scale_power(stripped: &str, commas: usize) -> i32 {
    let percent = stripped.bytes().filter(|&b| b == b'%').count();
    2 * i32::try_from(percent).unwrap_or(0) - 3 * i32::try_from(commas).unwrap_or(0)
}

/// How many decimals a format always shows, and how many it shows at most.
fn decimal_bounds(stripped: &str) -> (usize, usize) {
    let Some((_, decimals)) = stripped.split_once('.') else {
        return (0, 0);
    };
    let run = decimals.bytes().take_while(|&b| is_placeholder(b)).count();
    (decimals[..run].rfind('0').map_or(0, |i| i + 1), run)
}

fn scientific_start(stripped: &str) -> Option<usize> {
    stripped
        .as_bytes()
        .windows(3)
        .position(|w| matches!(w, [b'E' | b'e', b'+' | b'-', b'0']))
}

fn scientific(value: f64, stripped: &str, at: usize, decimals: usize, power_shift: i32) -> String {
    let (mantissa, power) = stripped.split_at(at);
    let integer_end = mantissa.find('.').unwrap_or(mantissa.len());
    let step = mantissa.as_bytes()[..integer_end]
        .iter()
        .rev()
        .take_while(|&&b| is_placeholder(b))
        .count()
        .max(1);
    let step = i32::try_from(step).unwrap_or(1);
    let zeros = power[2..].bytes().take_while(|&b| b == b'0').count();
    let group = |exponent: i32| exponent.div_euclid(step) * step;
    // The digits stay text: scaling by a power of ten would round at decade boundaries.
    let shift = if value == 0.0 { 0 } else { power_shift };
    let exponent = to_exponential(value, 17).1 + shift;
    let lead = usize::try_from(exponent - group(exponent)).unwrap_or(0);
    let (mut digits, rounded_exponent) = to_exponential(value, (decimals + lead).min(100));
    let exponent = rounded_exponent + shift;
    let shown = group(exponent);
    let places = usize::try_from(exponent - shown).unwrap_or(0) + 1;
    while digits.len() < places + decimals {
        digits.push('0');
    }
    let fraction = if decimals > 0 {
        format!(".{}", &digits[places..places + decimals])
    } else {
        String::new()
    };
    let sign = match (shown < 0, power.as_bytes()[1] == b'+') {
        (true, _) => "-",
        (false, true) => "+",
        (false, false) => "",
    };
    format!(
        "{}{fraction}E{sign}{:0zeros$}",
        &digits[..places],
        shown.unsigned_abs()
    )
}

fn placeholder_run(text: &str) -> usize {
    text.bytes().take_while(|&b| is_placeholder(b)).count()
}

/// Length of a denominator: placeholders, or a fixed number.
fn denominator_len(text: &str) -> usize {
    match placeholder_run(text) {
        0 => text.bytes().take_while(u8::is_ascii_digit).count(),
        run => run,
    }
}

/// The text before and after the `?/?` of a section.
fn fraction_affixes(section: &str, first: usize) -> Option<(String, String)> {
    for (rel, _) in section[first..].match_indices('/') {
        let at = first + rel;
        if !section[first..at]
            .trim_end()
            .bytes()
            .next_back()
            .is_some_and(is_placeholder)
        {
            continue;
        }
        let rest = section[at + 1..].trim_start();
        let len = denominator_len(rest);
        if len > 0 {
            return Some((affix_text(&section[..first]), affix_text(&rest[len..])));
        }
    }
    None
}

fn best_rational(value: f64, max: u32) -> (f64, u32) {
    let mut best = (0.0, 1);
    let mut best_error = value.abs();
    for den in 1..=max {
        let num = (value * f64::from(den)).round();
        let error = (value - num / f64::from(den)).abs();
        if error < best_error - 1e-12 {
            best_error = error;
            best = (num, den);
            if error < 1e-9 {
                break;
            }
        }
    }
    best
}

// Continued fractions bound the work without enumerating denominators. Compare the final
// convergent with the last intermediate convergent still inside the denominator limit.
#[allow(clippy::float_cmp)]
fn best_wide_rational(value: f64, digits: usize) -> (f64, f64) {
    if value.fract() == 0.0 {
        return (value, 1.0);
    }
    // Keep products and sums exact as integers in the same numeric model as the TS formatter.
    let maximum_safe_integer = 9_007_199_254_740_991.0;
    let decimal_digits = i32::try_from(digits)
        .unwrap_or(i32::MAX)
        .min(i32::try_from(f64::DIGITS).unwrap_or(i32::MAX));
    let limit =
        (10.0_f64.powi(decimal_digits) - 1.0).min((maximum_safe_integer / value.ceil()).floor());
    let (mut previous_numerator, mut previous_denominator) = (0.0, 1.0);
    let (mut numerator, mut denominator) = (1.0, 0.0);
    let mut tail = value;
    loop {
        let factor = tail.floor();
        if denominator > 0.0 {
            let allowed = ((limit - previous_denominator) / denominator).floor();
            if factor > allowed {
                let partial_numerator = previous_numerator + allowed * numerator;
                let partial_denominator = previous_denominator + allowed * denominator;
                let convergent_error = (value - numerator / denominator).abs();
                let partial_error = (value - partial_numerator / partial_denominator).abs();
                return if partial_error < convergent_error
                    || (partial_error == convergent_error && partial_denominator < denominator)
                {
                    (partial_numerator, partial_denominator)
                } else {
                    (numerator, denominator)
                };
            }
        }
        (previous_numerator, numerator) = (numerator, previous_numerator + factor * numerator);
        (previous_denominator, denominator) =
            (denominator, previous_denominator + factor * denominator);
        let remainder = tail - factor;
        if remainder == 0.0 || numerator / denominator == value {
            return (numerator, denominator);
        }
        tail = 1.0 / remainder;
    }
}

/// Formats mixed or improper fractions such as `# ?/?` or `0 ??/16`.
#[allow(clippy::float_cmp)]
fn fraction(value: f64, stripped: &str) -> Option<String> {
    let (before, denominator) = stripped.trim().rsplit_once('/')?;
    let denominator = denominator.trim_start();
    if denominator.is_empty() || denominator_len(denominator) != denominator.len() {
        return None;
    }
    let before = before.trim_end();
    let run = before
        .bytes()
        .rev()
        .take_while(|&b| is_placeholder(b))
        .count();
    if run == 0 {
        return None;
    }
    let mixed = !before[..before.len() - run].trim().is_empty();
    let fixed: u32 = denominator.parse().unwrap_or(0);
    let whole = if mixed { value.floor() } else { 0.0 };
    let rest = value - whole;
    let (num, den) = if fixed > 0 {
        ((rest * f64::from(fixed)).round(), f64::from(fixed))
    } else if denominator.len() <= 3 {
        let digits = u32::try_from(denominator.len()).unwrap_or(3);
        let (num, den) = best_rational(rest, 10_u32.pow(digits) - 1);
        (num, f64::from(den))
    } else {
        best_wide_rational(rest, denominator.len())
    };
    Some(if mixed && num == 0.0 {
        format!("{whole}")
    } else if mixed && num == den {
        format!("{}", whole + 1.0)
    } else if whole > 0.0 {
        format!("{whole} {num}/{den}")
    } else {
        format!("{num}/{den}")
    })
}

enum Slot<'a> {
    Digit(u8),
    Literal(&'a str),
}

/// Reads an integer mask, or `None` when no literal sits between its digit placeholders.
fn digit_mask(section: &str) -> Option<Vec<Slot<'_>>> {
    let mut slots = Vec::new();
    let mut i = 0;
    while i < section.len() {
        let b = section.as_bytes()[i];
        if matches!(b, b'.' | b',' | b'%' | b'/') {
            return None;
        }
        if is_placeholder(b) {
            slots.push(Slot::Digit(b));
            i += 1;
            continue;
        }
        let (text, len) = read_affix(&section[i..]);
        if !text.is_empty() {
            slots.push(Slot::Literal(text));
        }
        i += len;
    }
    let is_digit = |s: &Slot<'_>| matches!(s, Slot::Digit(_));
    let first = slots.iter().position(is_digit)?;
    let last = slots.iter().rposition(is_digit)?;
    slots[first..last]
        .iter()
        .any(|s| !is_digit(s))
        .then_some(slots)
}

/// Fills masks such as `000-0000-0000` from the right; digits beyond the mask go in front.
fn fill_mask(integer: &str, slots: &[Slot<'_>], ideographic: bool) -> String {
    let masks: Vec<u8> = slots
        .iter()
        .filter_map(|s| match s {
            Slot::Digit(b) => Some(*b),
            Slot::Literal(_) => None,
        })
        .collect();
    let min = masks
        .iter()
        .position(|&b| b == b'0')
        .map_or(0, |i| masks.len() - i);
    let integer = if integer == "0" { "" } else { integer };
    let digits = format!("{integer:0>min$}");
    let mut extra = &digits[..digits.len().saturating_sub(masks.len())];
    let mut missing = masks.len().saturating_sub(digits.len());
    let mut rest = digits[extra.len()..].chars();
    let mut out = NumberOutput::new(ideographic);
    for slot in slots {
        match slot {
            Slot::Literal(text) => out.literal(text),
            Slot::Digit(mask) => {
                let output = out.number();
                output.push_str(std::mem::take(&mut extra));
                if missing > 0 {
                    missing -= 1;
                    output.push_str(if *mask == b'?' { " " } else { "" });
                } else {
                    output.extend(rest.next());
                }
            }
        }
    }
    out.finish()
}

fn decimal(value: f64, stripped: &str, power: i32) -> String {
    let (min_decimals, max_decimals) = decimal_bounds(stripped);
    let scaled = value * 10_f64.powi(power);
    let (int, mut frac) = round_decimal_half_up(scaled, max_decimals);
    let integer_mask = stripped.split('.').next().unwrap_or(stripped);
    let zeros = integer_mask.bytes().filter(|&b| b == b'0').count();
    // `#` and `?` show no digit for an integer part of zero, so `#.##` turns 0.47 into `.47`.
    let int = if int == "0" && zeros == 0 {
        String::new()
    } else {
        format!("{int:0>zeros$}")
    };
    let int = if stripped.trim_end_matches(',').contains(',') {
        insert_commas(&int)
    } else {
        int
    };
    if max_decimals == 0 {
        return int;
    }
    while frac.len() > min_decimals && frac.ends_with('0') {
        frac.pop();
    }
    // The written decimal point stays even when every optional digit after it is empty (#2844).
    format!("{int}.{frac}")
}

/// Formats the size of a number with a section that has digit placeholders.
pub(crate) fn format_body(
    value: f64,
    section: &str,
    stripped: &str,
    sign: &str,
    ideographic: bool,
) -> String {
    let (prefix, suffix) = placeholder_bounds(section)
        .map_or_default(|(first, last)| (&section[..first], &section[last + 1..]));
    let commas = scale_commas(stripped);
    let power = scale_power(stripped, commas.len());
    let (suffix, mask) = if commas.is_empty() {
        (affix_text(suffix), Cow::Borrowed(stripped))
    } else {
        (
            affix_text(suffix.trim_start_matches(',')),
            Cow::Owned(format!(
                "{}{}",
                &stripped[..commas.start],
                &stripped[commas.end..]
            )),
        )
    };
    let body = if let Some(at) = scientific_start(&mask) {
        scientific(value, &mask, at, decimal_bounds(&mask).1, power)
    } else if let Some(slots) = digit_mask(section) {
        let integer = round_decimal_half_up(value, 0).0;
        return format!("{sign}{}", fill_mask(&integer, &slots, ideographic));
    } else if let Some((before, after)) = fraction_affixes(section, prefix.len())
        && let Some(text) = fraction(value, stripped)
    {
        return format!("{sign}{before}{}{after}", db_number(text, ideographic));
    } else {
        decimal(value, &mask, power)
    };
    format!(
        "{sign}{}{}{suffix}",
        affix_text(prefix),
        db_number(body, ideographic)
    )
}
