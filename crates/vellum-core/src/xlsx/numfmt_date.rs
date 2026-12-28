//! Excel 1900/1904 date serial conversion and date/time numFmt formatting (#3872).

use std::fmt::Write as _;

pub use crate::xlsx::numfmt_round::parse_iso_date_to_serial;
use crate::xlsx::numfmt_round::{civil_from_days, days_from_civil};

const MONTH_SHORT: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];
const MONTH_LONG: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];
const DAY_SHORT: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_LONG: [&str; 7] = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
];
const KO_DAY_SHORT: [&str; 7] = ["일", "월", "화", "수", "목", "금", "토"];
const KO_DAY_LONG: [&str; 7] = [
    "일요일",
    "월요일",
    "화요일",
    "수요일",
    "목요일",
    "금요일",
    "토요일",
];

#[derive(Debug, Clone)]
enum DateToken {
    Lit(String),
    Code { raw: String, lower: String },
}

#[must_use]
pub fn is_date_or_time_format(num_fmt_id: u32, stripped: &str, section: &str) -> bool {
    if matches!(num_fmt_id, 14..=22 | 27..=36 | 45..=47 | 50..=58) {
        return true;
    }
    let lower_sec = section.to_ascii_lowercase();
    if lower_sec.contains("[h]") || lower_sec.contains("[m]") || lower_sec.contains("[s]") {
        return true;
    }
    if stripped.chars().any(|c| matches!(c, '0' | '#' | '?')) {
        return false;
    }
    let lower = stripped.to_ascii_lowercase();
    lower.contains('y')
        || lower.contains('m')
        || lower.contains('d')
        || lower.contains('h')
        || lower.contains('s')
}

fn tokenize_date_format(section: &str) -> Vec<DateToken> {
    let mut tokens = Vec::new();
    let chars: Vec<char> = section.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        let ch = chars[i];
        if ch == '['
            && let Some(rel_end) = chars[i + 1..].iter().position(|&c| c == ']')
        {
            let raw: String = chars[i..=i + 1 + rel_end].iter().collect();
            let lower = raw.to_ascii_lowercase();
            let inner = &lower[1..lower.len() - 1];
            if !inner.is_empty()
                && (inner.chars().all(|c| c == 'h')
                    || inner.chars().all(|c| c == 'm')
                    || inner.chars().all(|c| c == 's'))
            {
                tokens.push(DateToken::Code { raw, lower });
            }
            i = i + 2 + rel_end;
            continue;
        }
        if ch == '"' {
            if let Some(rel_end) = chars[i + 1..].iter().position(|&c| c == '"') {
                let lit: String = chars[i + 1..i + 1 + rel_end].iter().collect();
                if !lit.is_empty() {
                    tokens.push(DateToken::Lit(lit));
                }
                i = i + 2 + rel_end;
                continue;
            }
            let lit: String = chars[i + 1..].iter().collect();
            if !lit.is_empty() {
                tokens.push(DateToken::Lit(lit));
            }
            break;
        }
        if ch == '\\' {
            if let Some(&next_ch) = chars.get(i + 1) {
                tokens.push(DateToken::Lit(next_ch.to_string()));
            }
            i = (i + 2).min(chars.len());
            continue;
        }
        if ch == '_' {
            tokens.push(DateToken::Lit(" ".to_string()));
            i = (i + 2).min(chars.len());
            continue;
        }
        if ch == '*' {
            i = (i + 2).min(chars.len());
            continue;
        }
        let rest: String = chars[i..].iter().collect();
        if let Some(ampm) = ["오전/오후", "AM/PM", "am/pm", "A/P", "a/p"]
            .iter()
            .find(|&&p| rest.starts_with(p))
        {
            tokens.push(DateToken::Code {
                raw: (*ampm).to_string(),
                lower: ampm.to_ascii_lowercase(),
            });
            i += ampm.chars().count();
            continue;
        }
        if ch == '.' && chars.get(i + 1) == Some(&'0') {
            let mut j = i + 1;
            while j < chars.len() && chars[j] == '0' {
                j += 1;
            }
            let raw: String = chars[i..j].iter().collect();
            tokens.push(DateToken::Code {
                lower: raw.clone(),
                raw,
            });
            i = j;
            continue;
        }
        let lc = ch.to_ascii_lowercase();
        if matches!(lc, 'y' | 'm' | 'd' | 'h' | 's' | 'a' | 'g' | 'e') {
            let mut j = i + 1;
            while j < chars.len() && chars[j].to_ascii_lowercase() == lc {
                j += 1;
            }
            let raw: String = chars[i..j].iter().collect();
            tokens.push(DateToken::Code {
                lower: raw.to_ascii_lowercase(),
                raw,
            });
            i = j;
            continue;
        }
        tokens.push(DateToken::Lit(ch.to_string()));
        i += 1;
    }
    tokens
}

fn is_minute_context(tokens: &[DateToken], idx: usize) -> bool {
    for tok in tokens[..idx].iter().rev() {
        if let DateToken::Code { lower, .. } = tok {
            if lower.starts_with('h') || lower.starts_with("[h") {
                return true;
            }
            break;
        }
    }
    for tok in &tokens[idx + 1..] {
        if let DateToken::Code { lower, .. } = tok {
            if lower.starts_with('s') || lower.starts_with("[s") {
                return true;
            }
            break;
        }
    }
    false
}

struct DateParts {
    days: i64,
    year: i64,
    month: u32,
    day: u32,
    weekday: usize,
    hour24: u32,
    hour12: u32,
    minute: u32,
    second: u32,
    millis: u32,
    has_ampm: bool,
}

fn emit_date_token(out: &mut String, tokens: &[DateToken], idx: usize, p: &DateParts) {
    match &tokens[idx] {
        DateToken::Lit(s) => out.push_str(s),
        DateToken::Code { raw, lower } => match lower.as_str() {
            "오전/오후" => out.push_str(if p.hour24 < 12 { "오전" } else { "오후" }),
            "am/pm" | "a/p" => {
                let lbl = match (lower.as_str(), p.hour24 < 12) {
                    ("am/pm", true) => "AM",
                    ("am/pm", false) => "PM",
                    (_, true) => "A",
                    (_, false) => "P",
                };
                if raw == lower {
                    out.push_str(&lbl.to_ascii_lowercase());
                } else {
                    out.push_str(lbl);
                }
            }
            s if s.starts_with(".0") => {
                let digits = (s.len() - 1).min(3);
                let ms_str = format!("{:03}", p.millis);
                out.push('.');
                out.push_str(&ms_str[..digits]);
            }
            s if s.starts_with("[h") => {
                let total_h = p.days * 24 + i64::from(p.hour24);
                let width = s.len().saturating_sub(2);
                let _ = write!(out, "{total_h:0width$}");
            }
            s if s.starts_with("[m") => {
                let total_m = (p.days * 24 + i64::from(p.hour24)) * 60 + i64::from(p.minute);
                let width = s.len().saturating_sub(2);
                let _ = write!(out, "{total_m:0width$}");
            }
            s if s.starts_with("[s") => {
                let elapsed_sec = ((p.days * 24 + i64::from(p.hour24)) * 60 + i64::from(p.minute))
                    * 60
                    + i64::from(p.second);
                let width = s.len().saturating_sub(2);
                let _ = write!(out, "{elapsed_sec:0width$}");
            }
            s if s.starts_with('y') => {
                if s.len() <= 2 {
                    let _ = write!(out, "{:02}", p.year.rem_euclid(100));
                } else {
                    let _ = write!(out, "{:04}", p.year);
                }
            }
            s if s.starts_with('m') => {
                if is_minute_context(tokens, idx) {
                    if s.len() >= 2 {
                        let _ = write!(out, "{:02}", p.minute);
                    } else {
                        let _ = write!(out, "{}", p.minute);
                    }
                } else {
                    let m_idx = (p.month.saturating_sub(1) as usize).min(11);
                    match s.len() {
                        1 => {
                            let _ = write!(out, "{}", p.month);
                        }
                        2 => {
                            let _ = write!(out, "{:02}", p.month);
                        }
                        3 => out.push_str(MONTH_SHORT[m_idx]),
                        4 => out.push_str(MONTH_LONG[m_idx]),
                        _ => out.push_str(&MONTH_LONG[m_idx][..1]),
                    }
                }
            }
            s if s.starts_with('d') => match s.len() {
                1 => {
                    let _ = write!(out, "{}", p.day);
                }
                2 => {
                    let _ = write!(out, "{:02}", p.day);
                }
                3 => out.push_str(DAY_SHORT[p.weekday]),
                _ => out.push_str(DAY_LONG[p.weekday]),
            },
            "aaa" => out.push_str(KO_DAY_SHORT[p.weekday]),
            "aaaa" => out.push_str(KO_DAY_LONG[p.weekday]),
            s if s.starts_with('h') => {
                let h = if p.has_ampm { p.hour12 } else { p.hour24 };
                if s.len() >= 2 {
                    let _ = write!(out, "{h:02}");
                } else {
                    let _ = write!(out, "{h}");
                }
            }
            s if s.starts_with('s') => {
                if s.len() >= 2 {
                    let _ = write!(out, "{:02}", p.second);
                } else {
                    let _ = write!(out, "{}", p.second);
                }
            }
            _ => out.push_str(raw),
        },
    }
}

#[must_use]
#[allow(clippy::cast_possible_truncation)]
pub fn format_excel_date(serial: f64, section: &str, date1904: bool) -> String {
    if !serial.is_finite() || serial < 0.0 {
        return "########".to_string();
    }
    let tokens = tokenize_date_format(section);
    let has_seconds = tokens.iter().any(|t| {
        matches!(t, DateToken::Code { lower, .. } if lower.starts_with('s') || lower.starts_with(".0") || lower.starts_with("[s"))
    });
    let frac_prec = tokens.iter().find_map(|t| match t {
        DateToken::Code { lower, .. } if lower.starts_with(".0") => Some((lower.len() - 1).min(3)),
        _ => None,
    });
    let adj_serial = if has_seconds {
        let exp = i32::try_from(frac_prec.unwrap_or(0)).unwrap_or(0);
        let scale = 10_f64.powi(exp);
        (serial * 86_400.0 * scale).round() / scale / 86_400.0
    } else {
        serial
    };

    let total_ms = (adj_serial * 86_400_000.0).round() as i64;
    let days = total_ms / 86_400_000;
    let day_ms = (total_ms - days * 86_400_000).max(0).cast_unsigned();
    let (year, month, day, weekday) = if date1904 {
        let z = days_from_civil(1904, 1, 1) + days;
        let (y, m, d) = civil_from_days(z);
        let wd = usize::try_from((z + 4).rem_euclid(7)).unwrap_or(0);
        (y, m, d, wd)
    } else {
        let wd = usize::try_from((days + 6).rem_euclid(7)).unwrap_or(0);
        if days == 0 {
            (1900, 1, 0, wd)
        } else if days == 60 {
            (1900, 2, 29, wd)
        } else {
            let real_day = if days > 60 { days - 1 } else { days };
            let z = days_from_civil(1899, 12, 31) + real_day;
            let (y, m, d) = civil_from_days(z);
            (y, m, d, wd)
        }
    };

    let hour24 = u32::try_from(day_ms / 3_600_000).unwrap_or(0);
    let minute = u32::try_from((day_ms % 3_600_000) / 60_000).unwrap_or(0);
    let second = u32::try_from((day_ms % 60_000) / 1_000).unwrap_or(0);
    let millis = u32::try_from(day_ms % 1_000).unwrap_or(0);
    let has_ampm = tokens.iter().any(|t| {
        matches!(t, DateToken::Code { lower, .. } if matches!(lower.as_str(), "am/pm" | "a/p" | "오전/오후"))
    });
    let hour12 = match hour24 % 12 {
        0 => 12,
        h => h,
    };
    let parts = DateParts {
        days,
        year,
        month,
        day,
        weekday,
        hour24,
        hour12,
        minute,
        second,
        millis,
        has_ampm,
    };

    let mut out = String::new();
    for idx in 0..tokens.len() {
        emit_date_token(&mut out, &tokens, idx, &parts);
    }
    out
}
