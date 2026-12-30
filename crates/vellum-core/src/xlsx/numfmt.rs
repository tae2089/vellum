//! Excel number & text formatting (`numFmt`) with section selection (#3872).

use std::collections::HashMap;

use crate::xlsx::colors::extract_numfmt_color;
use crate::xlsx::numfmt_body::format_body;
use crate::xlsx::numfmt_date::{format_excel_date_locale, is_date_or_time_format};
use crate::xlsx::numfmt_locale::{db_number, has_db_num1, normalize_dbnum1_mask};
use crate::xlsx::numfmt_round::general_number;
pub use crate::xlsx::numfmt_round::{
    builtin_numfmt, builtin_numfmt_for_locale, format_general_number, round_decimal_half_up,
};
pub use crate::xlsx::numfmt_section::XlsxFillText;
use crate::xlsx::numfmt_section::{
    affix_text, general_or_at, has_general, mark_fill, pick_section, split_sections,
    strip_directives, take_fill,
};

/// A displayed value with its section colour and the place of its fill character.
#[derive(Debug, Clone, Default)]
pub struct FormattedValue {
    pub text: String,
    pub color: Option<String>,
    pub fill: Option<XlsxFillText>,
}

impl FormattedValue {
    fn plain(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            ..Self::default()
        }
    }

    fn filled(text: String, color: Option<String>) -> Self {
        let (text, fill) = take_fill(text);
        Self { text, color, fill }
    }
}

/// Looks up the format code of a cell; `None` falls back to the default display. Codes beyond the
/// caps never get here: the styles leave them out (#1388).
fn resolve_code<'a, S: std::hash::BuildHasher>(
    num_fmt_id: Option<u32>,
    custom_formats: &'a HashMap<u32, String, S>,
    locale: Option<&str>,
) -> Option<&'a str> {
    let id = num_fmt_id.filter(|&id| id != 0)?;
    custom_formats
        .get(&id)
        .map(String::as_str)
        .or_else(|| builtin_numfmt_for_locale(id, locale.unwrap_or("ko-KR")))
        .filter(|code| !code.is_empty())
}

#[must_use]
pub fn format_xlsx_number<S: std::hash::BuildHasher>(
    raw_value: &str,
    num_fmt_id: Option<u32>,
    custom_formats: &HashMap<u32, String, S>,
    date1904: bool,
    indexed_colors: &[String],
) -> FormattedValue {
    match raw_value.trim().parse::<f64>() {
        Ok(num) if num.is_finite() => {
            format_xlsx_number_val(num, num_fmt_id, custom_formats, date1904, indexed_colors)
        }
        _ => FormattedValue::plain(raw_value),
    }
}

fn general_text(section: &str, value: f64, sign: &str, ideographic: bool) -> String {
    let full = general_number(value);
    // Ideographic digits cannot spell an exponent, so `[DBNum1]` keeps every digit.
    if ideographic {
        let localized = db_number(full, true);
        general_or_at(section, &localized, sign, &localized)
    } else {
        general_or_at(section, &full, sign, &format_general_number(value))
    }
}

#[must_use]
pub fn format_xlsx_number_val_locale<S: std::hash::BuildHasher>(
    num: f64,
    num_fmt_id: Option<u32>,
    custom_formats: &HashMap<u32, String, S>,
    date1904: bool,
    indexed_colors: &[String],
    locale: Option<&str>,
) -> FormattedValue {
    if !num.is_finite() {
        return FormattedValue::default();
    }
    let code = resolve_code(num_fmt_id, custom_formats, locale);
    let Some(code) = code.filter(|code| !code.eq_ignore_ascii_case("general")) else {
        return FormattedValue::plain(format_general_number(num));
    };
    let (picked, shows_minus) = pick_section(&split_sections(code), num);
    if picked.is_empty() {
        return FormattedValue::default();
    }
    let ideographic = has_db_num1(picked);
    let section = if ideographic {
        mark_fill(&normalize_dbnum1_mask(picked))
    } else {
        mark_fill(picked)
    };
    let color = extract_numfmt_color(&section, indexed_colors);
    let stripped = strip_directives(&section);
    if is_date_or_time_format(num_fmt_id.unwrap_or(0), &stripped, &section) {
        let serial = if date1904 && shows_minus {
            num.abs()
        } else {
            num
        };
        let date = format_excel_date_locale(serial, &section, date1904, locale);
        return FormattedValue::filled(date, color);
    }
    let sign = if num < 0.0 && !shows_minus { "-" } else { "" };
    let text = if stripped.contains(['0', '#', '?']) {
        format_body(num.abs(), &section, &stripped, sign, ideographic)
    } else if has_general(&stripped) || stripped.contains('@') {
        general_text(&section, num.abs(), sign, ideographic)
    } else {
        affix_text(&section)
    };
    FormattedValue::filled(text, color)
}

#[must_use]
pub fn format_xlsx_number_val<S: std::hash::BuildHasher>(
    num: f64,
    num_fmt_id: Option<u32>,
    custom_formats: &HashMap<u32, String, S>,
    date1904: bool,
    indexed_colors: &[String],
) -> FormattedValue {
    format_xlsx_number_val_locale(
        num,
        num_fmt_id,
        custom_formats,
        date1904,
        indexed_colors,
        None,
    )
}

/// Applies the text section (the fourth one, or a single `@` section) to a text cell (#1459, #1593).
#[must_use]
pub fn format_xlsx_text_locale<S: std::hash::BuildHasher>(
    raw_text: &str,
    num_fmt_id: Option<u32>,
    custom_formats: &HashMap<u32, String, S>,
    indexed_colors: &[String],
    locale: Option<&str>,
) -> FormattedValue {
    let Some(code) = resolve_code(num_fmt_id, custom_formats, locale) else {
        return FormattedValue::plain(raw_text);
    };
    let section = match split_sections(code).as_slice() {
        [_, _, _, text, ..] => *text,
        [only] if strip_directives(only).contains('@') => *only,
        _ => return FormattedValue::plain(raw_text),
    };
    if section.is_empty() {
        return FormattedValue::default();
    }
    let color = extract_numfmt_color(section, indexed_colors);
    let text = general_or_at(&mark_fill(section), raw_text, "", raw_text);
    FormattedValue::filled(text, color)
}

#[must_use]
pub fn format_xlsx_text<S: std::hash::BuildHasher>(
    raw_text: &str,
    num_fmt_id: Option<u32>,
    custom_formats: &HashMap<u32, String, S>,
    indexed_colors: &[String],
) -> FormattedValue {
    format_xlsx_text_locale(raw_text, num_fmt_id, custom_formats, indexed_colors, None)
}
