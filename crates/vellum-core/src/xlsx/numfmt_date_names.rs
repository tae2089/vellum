//! Month and weekday names in the language a `[$-412]` or `[$-ko-KR]` prefix asks for (#2786).

use crate::xlsx::numfmt_date_name_data::DATE_NAMES;

/// Names of one language, each list separated by `|`.
#[derive(Debug, Clone, Copy)]
pub(crate) struct DateNames {
    pub month_long: &'static str,
    pub month_short: &'static str,
    pub day_long: &'static str,
    pub day_short: &'static str,
    /// Names for `aaa`, which only East Asian formats define.
    pub day_narrow: Option<&'static str>,
}

const ENGLISH: DateNames = DateNames {
    month_long: "January|February|March|April|May|June|July|August|September|October|November|December",
    month_short: "Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec",
    day_long: "Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday",
    day_short: "Sun|Mon|Tue|Wed|Thu|Fri|Sat",
    day_narrow: None,
};
const KOREAN_DAY_LONG: &str = "일요일|월요일|화요일|수요일|목요일|금요일|토요일";
const KOREAN_DAY_SHORT: &str = "일|월|화|수|목|금|토";

pub(crate) fn pick(names: &'static str, idx: usize) -> &'static str {
    names.split('|').nth(idx).unwrap_or("")
}

impl DateNames {
    /// `aaaa` and `aaa` stay Korean unless the format asks for Chinese or Japanese.
    pub(crate) fn east_asian_day(&self, weekday: usize, long: bool) -> &'static str {
        match (self.day_narrow, long) {
            (Some(_), true) => pick(self.day_long, weekday),
            (Some(narrow), false) => pick(narrow, weekday),
            (None, true) => pick(KOREAN_DAY_LONG, weekday),
            (None, false) => pick(KOREAN_DAY_SHORT, weekday),
        }
    }
}

/// Windows language ids whose names differ from the default region of their primary language.
fn language_by_lcid(lcid: u32) -> Option<&'static str> {
    Some(match lcid {
        1028 | 5124 => "zh-TW",
        3076 => "zh-HK",
        2070 => "pt-PT",
        3079 => "de-AT",
        1050 | 4122 => "hr",
        5146 => "bs",
        2074 | 6170 | 9242 => "sr-Latn",
        2068 => "nn",
        _ => return language_by_primary_id(lcid & 0x3ff),
    })
}

fn language_by_primary_id(id: u32) -> Option<&'static str> {
    Some(match id {
        1 => "ar",
        2 => "bg",
        3 => "ca",
        4 => "zh-CN",
        5 => "cs",
        6 => "da",
        7 => "de",
        8 => "el",
        10 => "es",
        11 => "fi",
        12 => "fr",
        13 => "he",
        14 => "hu",
        15 => "is",
        16 => "it",
        17 => "ja",
        18 => "ko",
        19 => "nl",
        20 => "nb",
        21 => "pl",
        22 => "pt-BR",
        24 => "ro",
        25 => "ru",
        26 => "sr",
        27 => "sk",
        29 => "sv",
        30 => "th",
        31 => "tr",
        33 => "id",
        34 => "uk",
        36 => "sl",
        37 => "et",
        38 => "lv",
        39 => "lt",
        41 => "fa",
        42 => "vi",
        45 => "eu",
        57 => "hi",
        62 => "ms",
        86 => "gl",
        _ => return None,
    })
}

/// `[$-FC19]` is `[$-419]` with month names declined to follow a day number.
const DECLINED_LCID_FLAG: u32 = 0xfc00;

/// The text after `-` in the first `[$currency-locale]` of a format.
pub(crate) fn locale_tag(code: &str) -> Option<&str> {
    let mut rest = code;
    while let Some(at) = rest.find("[$") {
        rest = &rest[at + 2..];
        let end = rest.find(']')?;
        if let Some((_, tag)) = rest[..end].split_once('-') {
            let tag = tag.split(',').next().unwrap_or("");
            if !tag.is_empty() {
                return Some(tag);
            }
        }
    }
    None
}

fn find_row(tag: &str) -> Option<&'static str> {
    DATE_NAMES.lines().find(|row| {
        row.split('\t')
            .next()
            .is_some_and(|name| name.eq_ignore_ascii_case(tag))
    })
}

fn find_language(tag: &str) -> Option<&'static str> {
    let primary = tag.split('-').next().unwrap_or(tag);
    let default = match primary.to_ascii_lowercase().as_str() {
        "zh" => "zh-CN",
        "pt" => "pt-BR",
        "no" => "nb",
        _ => primary,
    };
    find_row(tag).or_else(|| find_row(default))
}

/// Resolves date names from an explicit `[$-...]` prefix, or falls back to `fallback_locale`.
pub(crate) fn resolve_date_names_with_fallback(
    code: &str,
    fallback_locale: Option<&str>,
) -> DateNames {
    let Some(tag) = locale_tag(code).or(fallback_locale) else {
        return ENGLISH;
    };
    let is_lcid = (3..=8).contains(&tag.len()) && tag.bytes().all(|b| b.is_ascii_hexdigit());
    let (row, declined) = if is_lcid {
        // The upper bits choose a calendar and digit shapes, not the language.
        let lcid = u32::from_str_radix(tag, 16).unwrap_or(0) & 0xffff;
        (
            language_by_lcid(lcid).and_then(find_row),
            lcid & DECLINED_LCID_FLAG == DECLINED_LCID_FLAG,
        )
    } else {
        (find_language(tag), false)
    };
    let Some(row) = row else {
        return ENGLISH;
    };
    let mut fields = row.split('\t').skip(1);
    let mut next = || fields.next().unwrap_or("");
    let (long, short, declined_long, declined_short) = (next(), next(), next(), next());
    let (day_long, day_short, narrow) = (next(), next(), next());
    let choose = |other: &'static str, usual: &'static str| {
        if declined && !other.is_empty() {
            other
        } else {
            usual
        }
    };
    DateNames {
        month_long: choose(declined_long, long),
        month_short: choose(declined_short, short),
        day_long,
        day_short,
        day_narrow: (!narrow.is_empty()).then_some(narrow),
    }
}

/// English for a format without a prefix, and for a language without a table.
#[allow(dead_code)]
pub(crate) fn resolve_date_names(code: &str) -> DateNames {
    resolve_date_names_with_fallback(code, None)
}
