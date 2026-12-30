//! Built-in Excel numFmt table, General number formatter, and half-up decimal rounding (#3872).

/// Validates an Excel number format code against the length (255) and per-section
/// integer (30) / fractional (30) digit caps (#1388).
#[must_use]
pub fn is_valid_numfmt_code(code: &str) -> bool {
    if code.encode_utf16().count() > 255 {
        return false;
    }
    let bytes = code.as_bytes();
    let mut i = 0usize;
    let mut int_d = 0usize;
    let mut frac_d = 0usize;
    let mut seen_dot = false;
    while i < bytes.len() {
        match bytes[i] {
            b'"' => {
                i = code[i + 1..].find('"').map_or(bytes.len(), |r| i + r + 2);
            }
            b'[' => {
                i = code[i + 1..].find(']').map_or(bytes.len(), |r| i + r + 2);
            }
            b'\\' | b'_' | b'*' => i = (i + 2).min(bytes.len()),
            b';' => {
                int_d = 0;
                frac_d = 0;
                seen_dot = false;
                i += 1;
            }
            b'.' => {
                seen_dot = true;
                i += 1;
            }
            b'0' | b'#' | b'?' => {
                if seen_dot {
                    frac_d += 1;
                    if frac_d > 30 {
                        return false;
                    }
                } else {
                    int_d += 1;
                    if int_d > 30 {
                        return false;
                    }
                }
                i += 1;
            }
            _ => i += 1,
        }
    }
    true
}

/// ECMA-376 §18.8.30 locale-specific built-in format codes for East Asian IDs `27..=36` and `50..=58`.
#[must_use]
pub fn builtin_numfmt_for_locale(id: u32, locale: &str) -> Option<&'static str> {
    let lang = locale.trim().to_ascii_lowercase();
    let east_asia = match id {
        27 | 36 | 50 | 52 | 55 | 57 => {
            if lang.starts_with("ja") {
                Some("[$-411]ge.m.d")
            } else if lang.starts_with("zh-tw")
                || lang.starts_with("zh-hk")
                || lang.starts_with("zh-hant")
            {
                Some("[$-404]e/m/d")
            } else if lang.starts_with("zh") {
                Some(r#"yyyy"年"m"月""#)
            } else {
                Some(r#"yyyy"년" m"월""#)
            }
        }
        28 | 29 | 51 | 53 | 54 | 56 | 58 => {
            if lang.starts_with("ja") || lang.starts_with("zh") {
                Some(r#"m"月"d"日""#)
            } else {
                Some(r#"m"월" d"일""#)
            }
        }
        30 => Some("m-d-yy"),
        31 => {
            if lang.starts_with("ja") || lang.starts_with("zh") {
                Some(r#"yyyy"年"m"月"d"日""#)
            } else {
                Some(r#"yyyy"년" m"월" d"일""#)
            }
        }
        32 => {
            if lang.starts_with("ja") || lang.starts_with("zh") {
                Some(r#"h"時"mm"分""#)
            } else {
                Some(r#"h"시" mm"분""#)
            }
        }
        33 => {
            if lang.starts_with("ja") || lang.starts_with("zh") {
                Some(r#"h"時"mm"分"ss"秒""#)
            } else {
                Some(r#"h"시" mm"분" ss"초""#)
            }
        }
        34 | 35 => Some("yyyy-mm-dd"),
        _ => None,
    };
    east_asia.or_else(|| builtin_numfmt_common(id))
}

fn builtin_numfmt_common(id: u32) -> Option<&'static str> {
    match id {
        1 => Some("0"),
        2 => Some("0.00"),
        3 | 41 => Some("#,##0"),
        4 | 43 => Some("#,##0.00"),
        5 => Some("$#,##0;($#,##0)"),
        6 => Some("$#,##0;[Red]($#,##0)"),
        7 => Some("$#,##0.00;($#,##0.00)"),
        8 => Some("$#,##0.00;[Red]($#,##0.00)"),
        9 => Some("0%"),
        10 => Some("0.00%"),
        11 => Some("0.00E+00"),
        12 => Some("# ?/?"),
        13 => Some("# ??/??"),
        14 => Some("yyyy-mm-dd"),
        15 => Some("d-mmm-yy"),
        16 => Some("d-mmm"),
        17 => Some("mmm-yy"),
        18 => Some("h:mm AM/PM"),
        19 => Some("h:mm:ss AM/PM"),
        20 => Some("h:mm"),
        21 => Some("h:mm:ss"),
        22 => Some("yyyy-mm-dd h:mm"),
        37 | 38 => Some("#,##0;(#,##0)"),
        39 | 40 => Some("#,##0.00;(#,##0.00)"),
        42 => Some("$#,##0"),
        44 => Some("$#,##0.00"),
        45 => Some("mm:ss"),
        46 => Some("[h]:mm:ss"),
        47 => Some("mm:ss.0"),
        48 => Some("##0.0E+0"),
        _ => None,
    }
}

#[must_use]
pub fn builtin_numfmt(id: u32) -> Option<&'static str> {
    builtin_numfmt_for_locale(id, "ko-KR")
}

/// The digits and exponent of a value with `decimals` digits after the first, rounded half up.
pub(crate) fn to_exponential(value: f64, decimals: usize) -> (String, i32) {
    let split = |raw: &str| {
        let (mantissa, exponent) = raw.split_once('e').unwrap_or((raw, "0"));
        (mantissa.replace('.', ""), exponent.parse().unwrap_or(0))
    };
    if decimals < 15 {
        // Rust rounds a tie to even. A tie shows as one more digit, a 5, in the shortest form.
        let (mut digits, exponent) = split(&format!("{value:e}"));
        if digits.len() <= decimals + 1 {
            digits.extend(std::iter::repeat_n('0', decimals + 1 - digits.len()));
            return (digits, exponent);
        }
        if digits.len() > decimals + 2 || !digits.ends_with('5') {
            return split(&format!("{value:.decimals$e}"));
        }
    }
    // Forty more digits than needed, so that rounding looks at the value itself.
    let (digits, exponent) = split(&format!("{value:.*e}", decimals + 40));
    let mut digits = digits.into_bytes();
    let up = digits.get(decimals + 1).is_some_and(|&d| d >= b'5');
    digits.truncate(decimals + 1);
    let longer = up && round_up(&mut digits);
    digits.truncate(decimals + 1);
    let text = String::from_utf8_lossy(&digits).into_owned();
    (text, exponent + i32::from(longer))
}

/// Adds one to the last digit; `true` when the number got one digit longer.
fn round_up(digits: &mut Vec<u8>) -> bool {
    for digit in digits.iter_mut().rev() {
        if *digit < b'9' {
            *digit += 1;
            return false;
        }
        *digit = b'0';
    }
    digits.insert(0, b'1');
    true
}

fn expand_plain_decimal(abs_val: f64) -> (String, String) {
    let (digits, exp) = to_exponential(abs_val, 14);
    let trimmed = digits.trim_end_matches('0');
    let digits = if trimmed.is_empty() { "0" } else { trimmed };
    let shift = exp.saturating_add(1);
    if shift <= 0 {
        let zeros = "0".repeat(usize::try_from(-shift).unwrap_or(0));
        ("0".to_string(), format!("{zeros}{digits}"))
    } else {
        let split = usize::try_from(shift).unwrap_or(0);
        if split >= digits.len() {
            let zeros = "0".repeat(split - digits.len());
            (format!("{digits}{zeros}"), String::new())
        } else {
            (digits[..split].to_string(), digits[split..].to_string())
        }
    }
}

/// Rounds half-up on the 15 significant digits Excel keeps, returning `(int_digits, frac_digits)`.
#[must_use]
pub fn round_decimal_half_up(abs_val: f64, max_decimals: usize) -> (String, String) {
    if abs_val == 0.0 {
        return ("0".to_string(), "0".repeat(max_decimals));
    }
    let (int_digits, frac_digits) = expand_plain_decimal(abs_val);
    let mut padded_frac = frac_digits;
    if padded_frac.len() <= max_decimals {
        padded_frac.push_str(&"0".repeat(max_decimals + 1 - padded_frac.len()));
    }
    let mut all: Vec<u8> = int_digits.bytes().collect();
    all.extend_from_slice(&padded_frac.as_bytes()[..max_decimals]);
    if padded_frac.as_bytes()[max_decimals] >= b'5' {
        round_up(&mut all);
    }
    let split_idx = all.len().saturating_sub(max_decimals);
    let raw_int = String::from_utf8_lossy(&all[..split_idx]);
    let trimmed_int = raw_int.trim_start_matches('0');
    let out_int = if trimmed_int.is_empty() {
        "0".to_string()
    } else {
        trimmed_int.to_string()
    };
    let out_frac = if max_decimals > 0 {
        String::from_utf8_lossy(&all[split_idx..]).into_owned()
    } else {
        String::new()
    };
    (out_int, out_frac)
}

fn trim_trailing_zeros(s: &str) -> String {
    if !s.contains('.') {
        return s.to_string();
    }
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

fn format_general_scientific(abs_val: f64) -> String {
    let (digits, exp) = to_exponential(abs_val, 5);
    let sign = if exp < 0 { '-' } else { '+' };
    let mantissa = trim_trailing_zeros(&format!("{}.{}", &digits[..1], &digits[1..]));
    format!("{mantissa}E{sign}{:02}", exp.unsigned_abs())
}

/// Every one of the 15 digits Excel keeps, with an exponent only for very large or small numbers.
pub(crate) fn general_number(abs_val: f64) -> String {
    if abs_val == 0.0 {
        return "0".to_string();
    }
    let (digits, exp) = to_exponential(abs_val, 14);
    if (-6..21).contains(&exp) {
        let (int, frac) = expand_plain_decimal(abs_val);
        return trim_trailing_zeros(&format!("{int}.{frac}"));
    }
    let sign = if exp < 0 { '-' } else { '+' };
    let mantissa = trim_trailing_zeros(&format!("{}.{}", &digits[..1], &digits[1..]));
    format!("{mantissa}E{sign}{:02}", exp.unsigned_abs())
}

#[must_use]
pub fn format_general_number(value: f64) -> String {
    const MAX_WIDTH: usize = 11;
    if !value.is_finite() {
        return String::new();
    }
    let sign = if value < 0.0 { "-" } else { "" };
    let abs_val = value.abs();
    if abs_val == 0.0 {
        return "0".to_string();
    }
    if abs_val < 1e11 && abs_val.fract() == 0.0 {
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let int_val = abs_val as u64;
        return if value < 0.0 {
            format!("-{int_val}")
        } else {
            int_val.to_string()
        };
    }
    let exp = to_exponential(abs_val, 14).1;
    let body = if exp >= 11 {
        format_general_scientific(abs_val)
    } else if exp < -4 {
        if exp >= -6 {
            let (int_p, frac_p) = round_decimal_half_up(abs_val, 12);
            let exact = trim_trailing_zeros(&format!("{int_p}.{frac_p}"));
            if exact.len() <= MAX_WIDTH {
                exact
            } else {
                format_general_scientific(abs_val)
            }
        } else {
            format_general_scientific(abs_val)
        }
    } else {
        let non_neg_exp = usize::try_from(exp.max(0)).unwrap_or(0);
        let dec = MAX_WIDTH.saturating_sub(2 + non_neg_exp);
        let (int_p, frac_p) = round_decimal_half_up(abs_val, dec);
        let text = if frac_p.is_empty() {
            int_p
        } else {
            trim_trailing_zeros(&format!("{int_p}.{frac_p}"))
        };
        if text.len() > MAX_WIDTH {
            format_general_scientific(abs_val)
        } else {
            text
        }
    };
    format!("{sign}{body}")
}

/// Howard Hinnant's civil-from-days algorithm (days since 1970-01-01 -> (year, month 1..12, day 1..31)).
pub(crate) fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097).cast_unsigned();
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe.cast_signed() + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    (
        year,
        u32::try_from(m).unwrap_or(1),
        u32::try_from(d).unwrap_or(1),
    )
}

pub(crate) fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400).cast_unsigned();
    let m = u64::from(month);
    let d = u64::from(day);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe.cast_signed() - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_east_asian_builtin_numfmt_by_locale() {
        assert_eq!(
            builtin_numfmt_for_locale(27, "ko-KR"),
            Some(r#"yyyy"년" m"월""#)
        );
        assert_eq!(
            builtin_numfmt_for_locale(27, "ja-JP"),
            Some("[$-411]ge.m.d")
        );
        assert_eq!(
            builtin_numfmt_for_locale(27, "zh-CN"),
            Some(r#"yyyy"年"m"月""#)
        );
        assert_eq!(
            builtin_numfmt_for_locale(31, "ja-JP"),
            Some(r#"yyyy"年"m"月"d"日""#)
        );
        assert_eq!(builtin_numfmt(27), Some(r#"yyyy"년" m"월""#));
    }
}
