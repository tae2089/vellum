//! Built-in Excel numFmt table, General number formatter, and half-up decimal rounding (#3872).

/// Validates an Excel number format code against the length (255) and per-section
/// integer (32) / fractional (32) digit caps (#1388).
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
                    if frac_d > 32 {
                        return false;
                    }
                } else {
                    int_d += 1;
                    if int_d > 32 {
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

#[must_use]
pub fn builtin_numfmt(id: u32) -> Option<&'static str> {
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
        14 | 34 | 35 => Some("yyyy-mm-dd"),
        15 => Some("d-mmm-yy"),
        16 => Some("d-mmm"),
        17 => Some("mmm-yy"),
        18 => Some("h:mm AM/PM"),
        19 => Some("h:mm:ss AM/PM"),
        20 => Some("h:mm"),
        21 => Some("h:mm:ss"),
        22 => Some("yyyy-mm-dd h:mm"),
        27 | 36 | 50 | 52 | 55 | 57 => Some(r#"yyyy"년" m"월""#),
        28 | 29 | 51 | 53 | 54 | 56 | 58 => Some(r#"m"월" d"일""#),
        30 => Some("m-d-yy"),
        31 => Some(r#"yyyy"년" m"월" d"일""#),
        32 => Some(r#"h"시" mm"분""#),
        33 => Some(r#"h"시" mm"분" ss"초""#),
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

fn expand_plain_decimal(abs_val: f64) -> (String, String) {
    let raw = format!("{abs_val:.14e}");
    let Some((mantissa, exp_str)) = raw.split_once('e') else {
        return ("0".to_string(), String::new());
    };
    let exp: i32 = exp_str.parse().unwrap_or(0);
    let trimmed_mant = mantissa.trim_end_matches('0').trim_end_matches('.');
    let (lead, rest) = trimmed_mant.split_once('.').unwrap_or((trimmed_mant, ""));
    let digits = format!("{lead}{rest}");
    let lead_len = i32::try_from(lead.len()).unwrap_or(0);
    let shift = lead_len.saturating_add(exp);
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
    let round_digit = padded_frac.as_bytes()[max_decimals].saturating_sub(b'0');
    if round_digit >= 5 {
        let mut carry = 1u8;
        for b in all.iter_mut().rev() {
            if carry == 0 {
                break;
            }
            let sum = (*b - b'0') + carry;
            *b = b'0' + (sum % 10);
            carry = u8::from(sum >= 10);
        }
        if carry > 0 {
            all.insert(0, b'1');
        }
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
    let raw = format!("{abs_val:.5e}");
    let Some((mant, exp_str)) = raw.split_once('e') else {
        return raw;
    };
    let exp: i32 = exp_str.parse().unwrap_or(0);
    let sign = if exp < 0 { '-' } else { '+' };
    format!(
        "{}E{sign}{:02}",
        trim_trailing_zeros(mant),
        exp.unsigned_abs()
    )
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
    let exp_raw = format!("{abs_val:.14e}");
    let exp: i32 = exp_raw
        .split_once('e')
        .and_then(|(_, e)| e.parse().ok())
        .unwrap_or(0);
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

pub(crate) fn split_format_sections(code: &str) -> Vec<&str> {
    let mut sections = Vec::new();
    let mut start = 0usize;
    let mut in_quotes = false;
    for (i, ch) in code.char_indices() {
        if ch == '"' {
            in_quotes = !in_quotes;
        } else if ch == ';' && !in_quotes {
            sections.push(&code[start..i]);
            start = i + 1;
        }
    }
    sections.push(&code[start..]);
    sections
}

pub(crate) fn strip_format_directives(section: &str) -> String {
    let mut out = String::with_capacity(section.len());
    let chars: Vec<char> = section.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        match chars[i] {
            '[' => {
                if let Some(rel) = chars[i + 1..].iter().position(|&c| c == ']') {
                    i += rel + 2;
                } else {
                    break;
                }
            }
            '"' => {
                if let Some(rel) = chars[i + 1..].iter().position(|&c| c == '"') {
                    i += rel + 2;
                } else {
                    break;
                }
            }
            '\\' | '_' | '*' => {
                i = (i + 2).min(chars.len());
            }
            ch => {
                out.push(ch);
                i += 1;
            }
        }
    }
    out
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

#[must_use]
#[allow(clippy::cast_precision_loss)]
pub fn parse_iso_date_to_serial(raw: &str, date1904: bool) -> Option<f64> {
    let s = raw.trim();
    if s.len() < 10 {
        return None;
    }
    let bytes = s.as_bytes();
    if bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let year: i64 = s[0..4].parse().ok()?;
    let month: u32 = s[5..7].parse().ok()?;
    let day: u32 = s[8..10].parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let mut frac = 0.0;
    if s.len() >= 19 && (bytes[10] == b'T' || bytes[10] == b' ') {
        let h: f64 = s[11..13].parse().ok()?;
        let m: f64 = s[14..16].parse().ok()?;
        let sec: f64 = s[17..19].parse().ok()?;
        frac = (h * 3600.0 + m * 60.0 + sec) / 86_400.0;
    }
    let days = days_from_civil(year, month, day);
    if date1904 {
        let epoch = days_from_civil(1904, 1, 1);
        Some((days - epoch) as f64 + frac)
    } else {
        let epoch = days_from_civil(1899, 12, 31);
        let diff = days - epoch;
        let serial_days = if diff >= 60 { diff + 1 } else { diff };
        Some(serial_days as f64 + frac)
    }
}
