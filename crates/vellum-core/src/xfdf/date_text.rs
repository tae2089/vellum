fn parse_digits(s: &str) -> Option<u32> {
    if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse::<u32>().ok()
}

pub(crate) fn is_valid_ymd(year: u32, month: u32, day: u32) -> bool {
    if !(1..=12).contains(&month) || day == 0 {
        return false;
    }
    let leap = year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    day <= max_day
}

fn is_valid_hms(hh: u32, mm: u32, ss: u32) -> bool {
    hh <= 23 && mm <= 59 && ss <= 59
}

fn parse_pdf_tz(tz_raw: &str) -> Option<String> {
    let tz = tz_raw.trim();
    if tz.is_empty() || tz.eq_ignore_ascii_case("z") {
        return Some("Z".to_string());
    }
    let sign = tz.chars().next().filter(|&c| c == '+' || c == '-')?;
    let rest = &tz[1..];
    let (h_str, m_str) = if let Some((h, m_part)) = rest.split_once('\'') {
        (h, m_part.strip_suffix('\'').unwrap_or(m_part))
    } else if rest.len() == 2 {
        (rest, "00")
    } else if rest.len() == 4 {
        (&rest[..2], &rest[2..4])
    } else {
        return None;
    };
    if h_str.len() != 2 {
        return None;
    }
    let hh = parse_digits(h_str)?;
    let mm = if m_str.is_empty() {
        0
    } else if m_str.len() == 2 {
        parse_digits(m_str)?
    } else {
        return None;
    };
    (hh <= 23 && mm <= 59).then(|| format!("{sign}{hh:02}:{mm:02}"))
}

/// Strictly parses a PDF date string (`D:YYYYMMDD[HH[MM[SS]]][Z|±HH['mm[']]]`).
pub(crate) fn parse_strict_pdf_date(raw: &str) -> Option<String> {
    let body = raw.strip_prefix("D:")?;
    let bytes = body.as_bytes();
    if bytes.len() < 8 {
        return None;
    }
    let year = parse_digits(&body[0..4])?;
    let month = parse_digits(&body[4..6])?;
    let day = parse_digits(&body[6..8])?;
    if !is_valid_ymd(year, month, day) {
        return None;
    }
    let mut pos = 8;
    let mut parts = [0u32; 3];
    for slot in &mut parts {
        if pos >= bytes.len() || matches!(bytes[pos], b'Z' | b'z' | b'+' | b'-') {
            break;
        }
        if pos + 2 > bytes.len() {
            return None;
        }
        *slot = parse_digits(&body[pos..pos + 2])?;
        pos += 2;
    }
    if !is_valid_hms(parts[0], parts[1], parts[2]) {
        return None;
    }
    let tz = parse_pdf_tz(&body[pos..])?;
    Some(format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}{tz}",
        parts[0], parts[1], parts[2]
    ))
}

fn parse_iso_tz(tz: &str) -> bool {
    if tz.is_empty() || tz.eq_ignore_ascii_case("z") {
        return true;
    }
    let Some(rest) = tz.strip_prefix('+').or_else(|| tz.strip_prefix('-')) else {
        return false;
    };
    let (h_str, m_str) = if let Some((h, m)) = rest.split_once(':') {
        (h, m)
    } else if rest.len() == 4 {
        (&rest[..2], &rest[2..4])
    } else if rest.len() == 2 {
        (rest, "00")
    } else {
        return false;
    };
    if h_str.len() != 2 || m_str.len() != 2 {
        return false;
    }
    matches!((parse_digits(h_str), parse_digits(m_str)), (Some(h), Some(m)) if h <= 23 && m <= 59)
}

/// Strictly validates an ISO-8601 date or datetime string without panicking.
pub(crate) fn parse_strict_iso_date(trimmed: &str) -> Option<String> {
    let b = trimmed.as_bytes();
    if b.len() < 10 || b.get(4) != Some(&b'-') || b.get(7) != Some(&b'-') {
        return None;
    }
    let (y, m, d) = (
        parse_digits(&trimmed[0..4])?,
        parse_digits(&trimmed[5..7])?,
        parse_digits(&trimmed[8..10])?,
    );
    if !is_valid_ymd(y, m, d) {
        return None;
    }
    if trimmed.len() == 10 {
        return Some(trimmed.to_string());
    }
    let after_sep = trimmed[10..].strip_prefix(['T', 't', ' '])?;
    if after_sep.len() < 5 || after_sep.as_bytes().get(2) != Some(&b':') {
        return None;
    }
    let (hh, mm) = (
        parse_digits(&after_sep[0..2])?,
        parse_digits(&after_sep[3..5])?,
    );
    let mut rest = &after_sep[5..];
    let ss = if let Some(after_colon) = rest.strip_prefix(':') {
        if after_colon.len() < 2 {
            return None;
        }
        rest = &after_colon[2..];
        parse_digits(&after_colon[0..2])?
    } else {
        0
    };
    if !is_valid_hms(hh, mm, ss) {
        return None;
    }
    if let Some(after_dot) = rest.strip_prefix('.') {
        let frac_len = after_dot.bytes().take_while(u8::is_ascii_digit).count();
        if frac_len == 0 {
            return None;
        }
        rest = &after_dot[frac_len..];
    }
    parse_iso_tz(rest).then(|| trimmed.to_string())
}

/// Strips XML/HTML tags FIRST while respecting quoted attribute values, then unescapes once (#1544).
pub(crate) fn strip_markup_to_plain_text(raw: &str, unescape_fn: fn(&str) -> String) -> String {
    let normalized = raw
        .replace("</p>", "\n")
        .replace("</P>", "\n")
        .replace("</div>", "\n")
        .replace("</DIV>", "\n")
        .replace("<br/>", "\n")
        .replace("<br />", "\n")
        .replace("<br>", "\n")
        .replace("<BR/>", "\n")
        .replace("<BR />", "\n")
        .replace("<BR>", "\n");
    let mut out = String::with_capacity(normalized.len());
    let mut in_tag = false;
    let mut quote: Option<char> = None;
    for ch in normalized.chars() {
        if in_tag {
            match quote {
                Some(q) if ch == q => quote = None,
                None if ch == '"' || ch == '\'' => quote = Some(ch),
                None if ch == '>' => in_tag = false,
                _ => {}
            }
        } else if ch == '<' {
            in_tag = true;
            quote = None;
        } else {
            out.push(ch);
        }
    }
    unescape_fn(&out)
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}
