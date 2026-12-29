//! Lengths of DOCX attributes: plain numbers in the attribute's unit, or `2.54cm` (#2693).

use crate::docx::styles::w_attr;

/// The leading whole number of a value, as every plain DOCX measure is read.
fn whole_number(raw: &str) -> Option<f64> {
    let text = raw.trim_start();
    let digits = text.strip_prefix(['-', '+']).unwrap_or(text);
    let len = digits.bytes().take_while(u8::is_ascii_digit).count();
    let end = text.len() - digits.len() + len;
    (len > 0).then(|| text[..end].parse().ok()).flatten()
}

/// A measure in the attribute's own unit, `per_point` of which make a point.
pub(crate) fn parse_measure(raw: &str, per_point: f64) -> Option<f64> {
    let text = raw.trim();
    let points = match text.get(text.len().saturating_sub(2)..) {
        Some("mm") => 72.0 / 25.4,
        Some("cm") => 72.0 / 2.54,
        Some("in") => 72.0,
        Some("pt") => 1.0,
        Some("pc" | "pi") => 12.0,
        _ => return whole_number(raw),
    };
    let number = &text[..text.len() - 2];
    let plain = number.strip_prefix('-').unwrap_or(number);
    let (int, frac) = plain.split_once('.').unwrap_or((plain, "0"));
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    if !digits(int) || !digits(frac) {
        return whole_number(raw);
    }
    number
        .parse::<f64>()
        .ok()
        .map(|n| n * points * per_point)
        .filter(|v| v.is_finite())
}

/// A twips attribute in points.
pub(crate) fn twips_pt(attrs: &str, key: &str) -> Option<f64> {
    parse_measure(w_attr(attrs, key)?, 20.0).map(|v| v / 20.0)
}
