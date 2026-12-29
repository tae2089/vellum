//! OOXML `w:numFmt` formatter matching `docx-numbering-fmt.ts` (#511).

const GANADA: [&str; 14] = [
    "가", "나", "다", "라", "마", "바", "사", "아", "자", "차", "카", "타", "파", "하",
];
const CHOSUNG: [&str; 14] = [
    "ㄱ", "ㄴ", "ㄷ", "ㄹ", "ㅁ", "ㅂ", "ㅅ", "ㅇ", "ㅈ", "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ",
];
const CIRCLED: [&str; 20] = [
    "①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩", "⑪", "⑫", "⑬", "⑭", "⑮", "⑯", "⑰", "⑱", "⑲",
    "⑳",
];
const KOREAN_DIGITS: [&str; 10] = ["영", "일", "이", "삼", "사", "오", "육", "칠", "팔", "구"];
const KOREAN_ONES: [&str; 10] = [
    "", "하나", "둘", "셋", "넷", "다섯", "여섯", "일곱", "여덟", "아홉",
];
const KOREAN_TENS: [&str; 10] = [
    "", "열", "스물", "서른", "마흔", "쉰", "예순", "일흔", "여든", "아흔",
];
const HANJA_DIGITS: [&str; 10] = ["〇", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
const HANJA_TENS: [&str; 4] = ["", "十", "百", "千"];

fn to_roman(num: usize) -> String {
    const PAIRS: [(usize, &str); 13] = [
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
    if num == 0 || num >= 4000 {
        return num.to_string();
    }
    let mut rem = num;
    let mut s = String::new();
    for (v, sym) in PAIRS {
        while rem >= v {
            s.push_str(sym);
            rem -= v;
        }
    }
    s
}

fn to_alpha(num: usize) -> String {
    if num == 0 || num > 1_000_000 {
        return num.to_string();
    }
    let idx = num - 1;
    let ch = char::from(b'A' + u8::try_from(idx % 26).unwrap_or(0));
    let count = (idx / 26 + 1).min(128);
    std::iter::repeat_n(ch, count).collect()
}

fn from_table(num: usize, table: &[&str]) -> String {
    num.checked_sub(1)
        .and_then(|i| table.get(i))
        .map_or_else(|| num.to_string(), |s| (*s).to_string())
}

fn to_ordinal(num: usize) -> String {
    let mod100 = num % 100;
    let suffix = if (11..=13).contains(&mod100) {
        "th"
    } else {
        match num % 10 {
            1 => "st",
            2 => "nd",
            3 => "rd",
            _ => "th",
        }
    };
    format!("{num}{suffix}")
}

fn to_korean_sino(num: usize) -> String {
    if num == 0 || num >= 100 {
        return num.to_string();
    }
    let tens = num / 10;
    let ones = num % 10;
    let mut s = String::new();
    if tens == 1 {
        s.push('십');
    } else if tens > 1 {
        s.push_str(KOREAN_DIGITS[tens]);
        s.push('십');
    }
    if ones > 0 {
        s.push_str(KOREAN_DIGITS[ones]);
    }
    s
}

fn to_chinese_counting(num: usize) -> String {
    if num == 0 {
        return "〇".to_string();
    }
    if num >= 10_000 {
        return num.to_string();
    }
    let mut rem = num;
    let mut out = String::new();
    for (i, unit) in [1000usize, 100, 10, 1].into_iter().enumerate() {
        let d = rem / unit;
        rem %= unit;
        if d == 0 {
            continue;
        }
        if !(unit == 10 && d == 1 && out.is_empty()) {
            out.push_str(HANJA_DIGITS[d]);
        }
        out.push_str(HANJA_TENS[3 - i]);
    }
    out
}

pub(crate) fn format_num_value(num: usize, fmt: &str, warnings: &mut Vec<String>) -> String {
    match fmt {
        "decimal" => num.to_string(),
        "decimalZero" => format!("{num:02}"),
        "ordinal" => to_ordinal(num),
        "upperRoman" => to_roman(num),
        "lowerRoman" => to_roman(num).to_ascii_lowercase(),
        "upperLetter" => to_alpha(num),
        "lowerLetter" => to_alpha(num).to_ascii_lowercase(),
        "ganada" | "hangul" => from_table(num, &GANADA),
        "chosung" => from_table(num, &CHOSUNG),
        "koreanCounting" => to_korean_sino(num),
        "koreanLegal" => {
            if num == 0 || num >= 100 {
                num.to_string()
            } else {
                format!("{}{}", KOREAN_TENS[num / 10], KOREAN_ONES[num % 10])
            }
        }
        "koreanDigital" => num
            .to_string()
            .chars()
            .map(|c| {
                c.to_digit(10)
                    .map_or_else(|| c.to_string(), |d| KOREAN_DIGITS[d as usize].to_string())
            })
            .collect(),
        "decimalEnclosedCircle" | "circledNumber" => from_table(num, &CIRCLED),
        "decimalFullWidth" | "decimalFullWidth2" => num
            .to_string()
            .chars()
            .map(|c| {
                c.to_digit(10)
                    .and_then(|d| char::from_u32(0xFF10 + d))
                    .unwrap_or(c)
            })
            .collect(),
        "chineseCounting" | "chineseCountingThousand" | "japaneseCounting" => {
            to_chinese_counting(num)
        }
        "bullet" => "•".to_string(),
        "none" => String::new(),
        other => {
            let msg = format!(
                "Unsupported DOCX list number format \"{other}\" — falling back to decimal."
            );
            if !warnings.contains(&msg) {
                warnings.push(msg);
            }
            num.to_string()
        }
    }
}
