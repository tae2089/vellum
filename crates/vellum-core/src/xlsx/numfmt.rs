//! Excel number & text formatting (`numFmt`) with section selection (#3872).

use std::collections::HashMap;

use crate::xlsx::colors::extract_numfmt_color;
use crate::xlsx::numfmt_date::{format_excel_date, is_date_or_time_format};
pub use crate::xlsx::numfmt_round::{builtin_numfmt, format_general_number, round_decimal_half_up};
use crate::xlsx::numfmt_round::{
    is_valid_numfmt_code, split_format_sections, strip_format_directives,
};

#[derive(Debug, Clone, Default)]
pub struct FormattedValue {
    pub text: String,
    pub color: Option<String>,
}

fn extract_affix_text(raw: &str) -> String {
    let mut out = String::new();
    let chars: Vec<char> = raw.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        match chars[i] {
            '[' => {
                if let Some(rel) = chars[i + 1..].iter().position(|&c| c == ']') {
                    let inner: String = chars[i + 1..i + 1 + rel].iter().collect();
                    if let Some(rest) = inner.strip_prefix('$') {
                        let currency = rest.split('-').next().unwrap_or("");
                        out.push_str(currency);
                    }
                    i += rel + 2;
                } else {
                    break;
                }
            }
            '"' => {
                if let Some(rel) = chars[i + 1..].iter().position(|&c| c == '"') {
                    for &c in &chars[i + 1..i + 1 + rel] {
                        out.push(c);
                    }
                    i += rel + 2;
                } else {
                    for &c in &chars[i + 1..] {
                        out.push(c);
                    }
                    break;
                }
            }
            '\\' => {
                if let Some(&c) = chars.get(i + 1) {
                    out.push(c);
                }
                i = (i + 2).min(chars.len());
            }
            '_' => {
                out.push(' ');
                i = (i + 2).min(chars.len());
            }
            '*' => {
                i = (i + 2).min(chars.len());
            }
            c => {
                out.push(c);
                i += 1;
            }
        }
    }
    out
}

fn find_numeric_token_bounds(section: &str) -> Option<(usize, usize)> {
    let bytes = section.as_bytes();
    let mut i = 0usize;
    let mut first = None;
    let mut last = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b'[' => {
                i = section[i + 1..]
                    .find(']')
                    .map_or(bytes.len(), |r| i + r + 2);
            }
            b'"' => {
                i = section[i + 1..]
                    .find('"')
                    .map_or(bytes.len(), |r| i + r + 2);
            }
            b'\\' | b'_' | b'*' => {
                i = (i + 2).min(bytes.len());
            }
            b'0' | b'#' | b'?' => {
                if first.is_none() {
                    first = Some(i);
                }
                last = i;
                i += 1;
            }
            _ => i += 1,
        }
    }
    first.map(|f| (f, last))
}

fn insert_commas(int_part: &str) -> String {
    if int_part.len() <= 3 {
        return int_part.to_string();
    }
    let mut out = String::with_capacity(int_part.len() + int_part.len() / 3);
    let rem = int_part.len() % 3;
    if rem > 0 {
        out.push_str(&int_part[..rem]);
    }
    for (idx, chunk) in int_part.as_bytes()[rem..].chunks(3).enumerate() {
        if rem > 0 || idx > 0 {
            out.push(',');
        }
        out.push_str(&String::from_utf8_lossy(chunk));
    }
    out
}

fn count_scale_commas(stripped: &str) -> usize {
    let stripped_bytes = stripped.as_bytes();
    for i in 0..stripped_bytes.len() {
        if matches!(stripped_bytes[i], b'0' | b'#' | b'?') {
            let mut j = i + 1;
            while j < stripped_bytes.len() && stripped_bytes[j] == b',' {
                j += 1;
            }
            if j > i + 1
                && (j == stripped_bytes.len()
                    || !matches!(stripped_bytes[j], b'0' | b'#' | b'?' | b','))
            {
                return j - i - 1;
            }
        }
    }
    0
}

fn parse_decimal_spec(stripped: &str) -> (usize, usize) {
    let Some(dot) = stripped.find('.') else {
        return (0, 0);
    };
    let mut min_z = 0usize;
    let mut max_d = 0usize;
    for ch in stripped[dot + 1..].chars() {
        if ch == '0' {
            max_d += 1;
            min_z = max_d;
        } else if ch == '#' || ch == '?' {
            max_d += 1;
        } else {
            break;
        }
    }
    (min_z, max_d)
}

fn format_numeric_body(abs_val: f64, section: &str, stripped: &str, leading_sign: &str) -> String {
    let (prefix, suffix) = match find_numeric_token_bounds(section) {
        Some((first, last)) => (
            extract_affix_text(&section[..first]),
            extract_affix_text(&section[last + 1..]),
        ),
        None => (String::new(), String::new()),
    };
    let scale_commas = count_scale_commas(stripped);
    let clean_suffix = if scale_commas > 0 {
        suffix.trim_start_matches(',')
    } else {
        suffix.as_str()
    };
    let (min_frac_zeros, max_decimals) = parse_decimal_spec(stripped);
    let upper = stripped.to_ascii_uppercase();
    if upper.contains("E+") || upper.contains("E-") {
        let raw = format!("{abs_val:.max_decimals$e}");
        let formatted_sci = if let Some((mant, exp_str)) = raw.split_once('e') {
            let exp: i32 = exp_str.parse().unwrap_or(0);
            let sign = if exp < 0 { '-' } else { '+' };
            format!("{mant}E{sign}{:02}", exp.unsigned_abs())
        } else {
            raw
        };
        return format!("{leading_sign}{prefix}{formatted_sci}{clean_suffix}");
    }

    let min_int_zeros = stripped
        .split('.')
        .next()
        .unwrap_or(stripped)
        .chars()
        .filter(|&c| c == '0')
        .count();
    let use_commas = stripped.trim_end_matches(',').contains(',');
    let percent_count = i32::try_from(stripped.chars().filter(|&c| c == '%').count()).unwrap_or(0);
    let scale_pow = i32::try_from(scale_commas).unwrap_or(0);
    let scaled = abs_val * 100_f64.powi(percent_count) / 1000_f64.powi(scale_pow);

    let (raw_int, mut raw_frac) = round_decimal_half_up(scaled, max_decimals);
    let padded_int = if raw_int == "0" && min_int_zeros == 0 {
        String::new()
    } else if raw_int.len() < min_int_zeros {
        format!("{}{raw_int}", "0".repeat(min_int_zeros - raw_int.len()))
    } else {
        raw_int
    };
    let int_out = if use_commas {
        insert_commas(&padded_int)
    } else {
        padded_int
    };
    let body = if max_decimals == 0 {
        int_out
    } else {
        while raw_frac.len() > min_frac_zeros && raw_frac.ends_with('0') {
            raw_frac.pop();
        }
        format!("{int_out}.{raw_frac}")
    };
    format!("{leading_sign}{prefix}{body}{clean_suffix}")
}

#[must_use]
pub fn format_xlsx_number<S: std::hash::BuildHasher>(
    raw_value: &str,
    num_fmt_id: Option<u32>,
    custom_formats: &HashMap<u32, String, S>,
    date1904: bool,
    indexed_colors: &[String],
) -> FormattedValue {
    if raw_value.is_empty() {
        return FormattedValue::default();
    }
    let Ok(num) = raw_value.trim().parse::<f64>() else {
        return FormattedValue {
            text: raw_value.to_string(),
            color: None,
        };
    };
    if !num.is_finite() {
        return FormattedValue {
            text: raw_value.to_string(),
            color: None,
        };
    }
    format_xlsx_number_val(num, num_fmt_id, custom_formats, date1904, indexed_colors)
}

#[must_use]
pub fn format_xlsx_number_val<S: std::hash::BuildHasher>(
    num: f64,
    num_fmt_id: Option<u32>,
    custom_formats: &HashMap<u32, String, S>,
    date1904: bool,
    indexed_colors: &[String],
) -> FormattedValue {
    if !num.is_finite() {
        return FormattedValue::default();
    }
    let Some(fmt_id) = num_fmt_id else {
        return FormattedValue {
            text: format_general_number(num),
            color: None,
        };
    };
    let code = custom_formats
        .get(&fmt_id)
        .map(String::as_str)
        .or_else(|| builtin_numfmt(fmt_id));
    let Some(code) = code else {
        return FormattedValue {
            text: format_general_number(num),
            color: None,
        };
    };
    if code.eq_ignore_ascii_case("general") || !is_valid_numfmt_code(code) {
        return FormattedValue {
            text: format_general_number(num),
            color: None,
        };
    }
    let sections = split_format_sections(code);
    let (section, neg_handled) = if num < 0.0 && sections.len() >= 2 {
        (sections[1], true)
    } else if num == 0.0 && sections.len() >= 3 {
        (sections[2], false)
    } else {
        (sections[0], false)
    };
    if section.is_empty() {
        return FormattedValue::default();
    }
    let color = extract_numfmt_color(section, indexed_colors);
    let stripped = strip_format_directives(section);
    if is_date_or_time_format(fmt_id, &stripped, section) {
        let serial = if date1904 && neg_handled {
            num.abs()
        } else {
            num
        };
        return FormattedValue {
            text: format_excel_date(serial, section, date1904),
            color,
        };
    }
    let leading_sign = if num < 0.0 && !neg_handled { "-" } else { "" };
    let text = if stripped.chars().any(|c| matches!(c, '0' | '#' | '?')) {
        format_numeric_body(num.abs(), section, &stripped, leading_sign)
    } else {
        format!("{leading_sign}{}", format_general_number(num.abs()))
    };
    FormattedValue { text, color }
}

#[must_use]
pub fn format_xlsx_text<S: std::hash::BuildHasher>(
    raw_text: &str,
    num_fmt_id: Option<u32>,
    custom_formats: &HashMap<u32, String, S>,
    indexed_colors: &[String],
) -> FormattedValue {
    let Some(fmt_id) = num_fmt_id else {
        return FormattedValue {
            text: raw_text.to_string(),
            color: None,
        };
    };
    let code = custom_formats
        .get(&fmt_id)
        .map(String::as_str)
        .or_else(|| builtin_numfmt(fmt_id));
    let Some(code) = code else {
        return FormattedValue {
            text: raw_text.to_string(),
            color: None,
        };
    };
    let sections = split_format_sections(code);
    let section = if sections.len() >= 4 {
        sections[3]
    } else if sections.len() == 1 && sections[0].contains('@') {
        sections[0]
    } else {
        return FormattedValue {
            text: raw_text.to_string(),
            color: None,
        };
    };
    let color = extract_numfmt_color(section, indexed_colors);
    let mut out = String::new();
    let chars: Vec<char> = section.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        match chars[i] {
            '[' => {
                i = chars[i + 1..]
                    .iter()
                    .position(|&c| c == ']')
                    .map_or(chars.len(), |r| i + r + 2);
            }
            '"' => {
                if let Some(rel) = chars[i + 1..].iter().position(|&c| c == '"') {
                    for &c in &chars[i + 1..i + 1 + rel] {
                        out.push(c);
                    }
                    i += rel + 2;
                } else {
                    break;
                }
            }
            '\\' => {
                if let Some(&c) = chars.get(i + 1) {
                    out.push(c);
                }
                i = (i + 2).min(chars.len());
            }
            '_' | '*' => {
                i = (i + 2).min(chars.len());
            }
            '@' => {
                out.push_str(raw_text);
                i += 1;
            }
            c => {
                out.push(c);
                i += 1;
            }
        }
    }
    FormattedValue { text: out, color }
}
