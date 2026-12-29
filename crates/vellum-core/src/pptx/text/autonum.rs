//! `a:buAutoNum`: the counters of a text body and the written numbers.

use std::collections::HashMap;

pub(crate) const UNSUPPORTED_WARNING: &str =
    "Some PPTX list number formats are not supported and are shown as Arabic numbers.";
const MAX_START: i64 = 32_767;
const MAX_REPEAT: usize = 128;

const HANGUL: &str = "가나다라마바사아자차카타파하";
const THAI: &str = "กขคงจฉชซฌญฎฏฐฑฒณดตถทธนบปผฝพฟภมยรลวศษสหฬอฮ";
const HEBREW: &str = "אבגדהוזחטיכלמנסעפצקרשת";
const HINDI_VOWELS: &str = "अआइईउऊऋएऐओऔ";
const HINDI_CONSONANTS: &str = "कखगघङचछजझञटठडढणतथदधनपफबभमयरलवशषसह";
const ARABIC_ALPHABET: &str = "أبتثجحخدذرزسشصضطظعغفقكلمنهوي";
const ARABIC_ABJAD: &str = "أبجدهوزحطيكلمنسعفصقرشتثخذضظغ";

/// The counters of one text body, one per level.
#[derive(Default)]
pub(crate) struct Counters {
    current: HashMap<usize, (String, i64)>,
    starts: HashMap<usize, i64>,
}

impl Counters {
    /// Forgets the levels from `from` down.
    pub(crate) fn reset_from(&mut self, from: usize) {
        self.current.retain(|level, _| *level < from);
    }

    /// The next marker of `level`; a written `start` that differs from the list's restarts it.
    pub(crate) fn next(&mut self, level: usize, kind: &str, start: Option<i64>) -> String {
        self.reset_from(level.saturating_add(1));
        let base = start.unwrap_or(1).clamp(1, MAX_START);
        let restarts = start.is_some() && self.starts.get(&level) != Some(&base);
        let previous = self
            .current
            .get(&level)
            .filter(|(k, _)| k == kind && !restarts)
            .map(|(_, n)| *n);
        let number = previous.map_or(base, |n| n.saturating_add(1));
        if previous.is_none() {
            self.starts.insert(level, base);
        }
        self.current.insert(level, (kind.to_string(), number));
        format(number, kind)
    }
}

fn roman(number: i64) -> String {
    if !(1..=3999).contains(&number) {
        return number.to_string();
    }
    let pairs = [
        (1000, "M"),
        (900, "CM"),
        (500, "D"),
        (400, "CD"),
        (100, "C"),
        (90, "XC"),
        (50, "L"),
        (40, "XL"),
        (10, "X"),
        (9, "IX"),
        (5, "V"),
        (4, "IV"),
        (1, "I"),
    ];
    let mut rest = number;
    let mut out = String::new();
    for (value, symbol) in pairs {
        while rest >= value {
            out.push_str(symbol);
            rest -= value;
        }
    }
    out
}

/// Past the last letter the letter repeats (aa, bb), as PowerPoint numbers lists.
fn letter(number: i64, letters: &str) -> String {
    let index = usize::try_from(number.saturating_sub(1)).unwrap_or(0);
    let count = letters.chars().count().max(1);
    let repeat = (index / count).saturating_add(1).min(MAX_REPEAT);
    letters
        .chars()
        .nth(index % count)
        .map_or_else(String::new, |c| c.to_string().repeat(repeat))
}

/// Chinese counting (十一, 一百零五) up to 9999; larger values stay Arabic.
fn hanzi(number: i64) -> String {
    if !(1..=9999).contains(&number) {
        return number.to_string();
    }
    let digits = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
    let mut out = String::new();
    let mut skipped = false;
    for (unit, name) in [(1000, "千"), (100, "百"), (10, "十"), (1, "")] {
        let digit = usize::try_from(number / unit % 10).unwrap_or(0);
        if digit == 0 {
            skipped = !out.is_empty();
            continue;
        }
        if skipped {
            out.push('零');
        }
        if !(unit == 10 && digit == 1 && out.is_empty()) {
            out.push_str(digits[digit]);
        }
        out.push_str(name);
        skipped = false;
    }
    out
}

/// Hebrew numbering writes ת once per full alphabet, then the remaining letter.
fn hebrew(number: i64) -> String {
    let index = usize::try_from(number.saturating_sub(1)).unwrap_or(0);
    let mut out = "ת".repeat((index / 22).min(MAX_REPEAT));
    out.extend(HEBREW.chars().nth(index % 22));
    out
}

/// The decimal digits of `number` in the block that starts at `zero`.
fn digits(number: i64, zero: u32) -> String {
    number
        .to_string()
        .chars()
        .map(|c| {
            c.to_digit(10)
                .and_then(|d| char::from_u32(zero + d))
                .unwrap_or(c)
        })
        .collect()
}

/// The number itself for script formats, or `None` for Latin and unknown ones.
fn script(number: i64, kind: &str) -> Option<String> {
    let lists = [
        ("hindiAlpha1", HINDI_CONSONANTS),
        ("hindiAlphaP", HINDI_VOWELS),
        ("arabic1", ARABIC_ALPHABET),
        ("arabic2", ARABIC_ABJAD),
        ("thaiAlpha", THAI),
    ];
    if let Some((_, letters)) = lists.iter().find(|(prefix, _)| kind.starts_with(prefix)) {
        return Some(letter(number, letters));
    }
    let written = if kind.starts_with("ea1") {
        hanzi(number)
    } else if kind.starts_with("thaiNum") {
        digits(number, 0x0e50)
    } else if kind.starts_with("hindiNum") {
        digits(number, 0x0966)
    } else if kind.starts_with("hebrew2") {
        hebrew(number)
    } else if kind.starts_with("arabicDb") {
        digits(number, 0xff10)
    } else {
        return None;
    };
    Some(written)
}

fn suffixed(core: &str, kind: &str) -> String {
    if kind.ends_with("Minus") {
        format!("{core}-")
    } else if kind.contains("ParenBoth") {
        format!("({core})")
    } else if kind.contains("ParenR") {
        format!("{core})")
    } else if kind.contains("Plain") {
        core.to_string()
    } else if kind.contains("DbPeriod") {
        format!("{core}．")
    } else {
        format!("{core}.")
    }
}

fn circled(number: i64, first: u32, last: i64) -> String {
    u32::try_from(number - 1)
        .ok()
        .filter(|_| (1..=last).contains(&number))
        .and_then(|n| char::from_u32(first + n))
        .map_or_else(|| format!("{number}."), |c| c.to_string())
}

pub(crate) fn format(number: i64, kind: &str) -> String {
    if kind.contains("circleNumWdBlack") {
        return circled(number, 0x2776, 10);
    }
    if kind.contains("circleNum") {
        return circled(number, 0x2460, 20);
    }
    let alpha = || letter(number, "abcdefghijklmnopqrstuvwxyz");
    let core = if kind.contains("romanLc") {
        roman(number).to_lowercase()
    } else if kind.contains("romanUc") {
        roman(number)
    } else if kind.contains("alphaLc") {
        alpha()
    } else if kind.contains("alphaUc") {
        alpha().to_uppercase()
    } else if let Some(written) = script(number, kind) {
        written
    } else {
        let lower = kind.to_ascii_lowercase();
        if ["kor", "ganada", "hangul"]
            .iter()
            .any(|k| lower.contains(k))
        {
            let index = usize::try_from(number.saturating_sub(1)).unwrap_or(0);
            HANGUL
                .chars()
                .nth(index % 14)
                .map_or_else(|| number.to_string(), |c| c.to_string())
        } else {
            number.to_string()
        }
    };
    suffixed(&core, kind)
}

fn one_of(value: &str, choices: &[&str]) -> bool {
    choices.contains(&value)
}

/// Whether a type is written as itself; others fall back to Arabic digits with a warning.
pub(crate) fn supported(kind: &str) -> bool {
    let paren = ["ParenBoth", "ParenR", "Period"];
    let lettered = |prefix: &str| {
        kind.strip_prefix(prefix)
            .is_some_and(|rest| one_of(rest, &paren))
    };
    [
        "alphaLc",
        "alphaUc",
        "romanLc",
        "romanUc",
        "thaiAlpha",
        "thaiNum",
    ]
    .iter()
    .any(|p| lettered(p))
        || kind.strip_prefix("arabic").is_some_and(|r| {
            one_of(
                r,
                &[
                    "ParenBoth",
                    "ParenR",
                    "Period",
                    "Plain",
                    "DbPeriod",
                    "DbPlain",
                    "1Minus",
                    "2Minus",
                ],
            )
        })
        || kind
            .strip_prefix("circleNum")
            .is_some_and(|r| one_of(r, &["DbPlain", "WdBlackPlain", "WdWhitePlain"]))
        || kind.strip_prefix("ea1").is_some_and(|r| {
            one_of(
                r,
                &[
                    "ChsPeriod",
                    "ChsPlain",
                    "ChtPeriod",
                    "ChtPlain",
                    "JpnKorPeriod",
                    "JpnKorPlain",
                    "JpnChsDbPeriod",
                ],
            )
        })
        || one_of(
            kind,
            &[
                "hindiNumParenR",
                "hindiNumPeriod",
                "hindiAlphaPeriod",
                "hindiAlpha1Period",
                "hebrew2Minus",
            ],
        )
}
