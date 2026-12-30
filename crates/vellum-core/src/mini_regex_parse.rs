//! Parser for `MiniRegex` supporting `{n,m}`, groups `(...)`/`(?:...)`,
//! `\b`/`\B`, `\d`/`\D`/`\w`/`\W`/`\s`/`\S`, character-class escapes, and multiline `^`/`$`.

#[derive(Debug, Clone)]
pub(crate) enum ClassItem {
    Range(char, char),
    Digit,
    NonDigit,
    Word,
    NonWord,
    Space,
    NonSpace,
}

#[derive(Debug, Clone)]
pub(crate) enum Atom {
    Any,
    Literal(char),
    Digit,
    NonDigit,
    Word,
    NonWord,
    Space,
    NonSpace,
    WordBoundary,
    NonWordBoundary,
    StartAnchor,
    EndAnchor,
    Class {
        negated: bool,
        items: Vec<ClassItem>,
    },
    Group(Vec<Branch>),
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct Quant {
    pub min: usize,
    pub max: Option<usize>,
    pub lazy: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct Piece {
    pub atom: Atom,
    pub quant: Quant,
}

#[derive(Debug, Clone)]
pub(crate) struct Branch {
    pub pieces: Vec<Piece>,
}

pub(crate) fn fold_char(ch: char, case_sensitive: bool) -> char {
    if case_sensitive {
        ch
    } else {
        ch.to_lowercase().next().unwrap_or(ch)
    }
}

fn parse_escape_atom(
    chars: &[char],
    idx: &mut usize,
    case_sensitive: bool,
) -> Result<Atom, String> {
    let ch = *chars
        .get(*idx)
        .ok_or_else(|| "trailing backslash in regex".to_string())?;
    *idx += 1;
    Ok(match ch {
        'd' => Atom::Digit,
        'D' => Atom::NonDigit,
        'w' => Atom::Word,
        'W' => Atom::NonWord,
        's' => Atom::Space,
        'S' => Atom::NonSpace,
        'b' => Atom::WordBoundary,
        'B' => Atom::NonWordBoundary,
        'n' => Atom::Literal('\n'),
        'r' => Atom::Literal('\r'),
        't' => Atom::Literal('\t'),
        '1'..='9' => {
            return Err(format!("unsupported backreference '\\{ch}' in regex"));
        }
        other => Atom::Literal(fold_char(other, case_sensitive)),
    })
}

fn parse_class_escape(
    chars: &[char],
    idx: &mut usize,
    case_sensitive: bool,
) -> Result<ClassItem, String> {
    let esc = *chars
        .get(*idx)
        .ok_or_else(|| "trailing backslash in character class".to_string())?;
    *idx += 1;
    Ok(match esc {
        'd' => ClassItem::Digit,
        'D' => ClassItem::NonDigit,
        'w' => ClassItem::Word,
        'W' => ClassItem::NonWord,
        's' => ClassItem::Space,
        'S' => ClassItem::NonSpace,
        'n' => ClassItem::Range('\n', '\n'),
        'r' => ClassItem::Range('\r', '\r'),
        't' => ClassItem::Range('\t', '\t'),
        other => {
            let c = fold_char(other, case_sensitive);
            ClassItem::Range(c, c)
        }
    })
}

fn parse_class(chars: &[char], idx: &mut usize, case_sensitive: bool) -> Result<Atom, String> {
    let negated = chars.get(*idx) == Some(&'^');
    if negated {
        *idx += 1;
    }
    let mut items = Vec::new();
    while *idx < chars.len() && chars[*idx] != ']' {
        if chars[*idx] == '\\' {
            *idx += 1;
            let item = parse_class_escape(chars, idx, case_sensitive)?;
            items.push(item);
            continue;
        }
        let start = chars[*idx];
        *idx += 1;
        if chars.get(*idx) == Some(&'-') && chars.get(*idx + 1).is_some_and(|c| *c != ']') {
            *idx += 1;
            let end_ch = if chars[*idx] == '\\' {
                *idx += 1;
                let e = *chars
                    .get(*idx)
                    .ok_or_else(|| "trailing backslash in character range".to_string())?;
                *idx += 1;
                match e {
                    'n' => '\n',
                    'r' => '\r',
                    't' => '\t',
                    other => other,
                }
            } else {
                let c = chars[*idx];
                *idx += 1;
                c
            };
            items.push(ClassItem::Range(start.min(end_ch), start.max(end_ch)));
        } else {
            let f = fold_char(start, case_sensitive);
            items.push(ClassItem::Range(f, f));
        }
    }
    if chars.get(*idx) != Some(&']') {
        return Err("unterminated character class '['".to_string());
    }
    *idx += 1;
    if items.is_empty() {
        return Err("empty character class '[]'".to_string());
    }
    Ok(Atom::Class { negated, items })
}

fn parse_brace_quant(chars: &[char], idx: &mut usize) -> Result<Quant, String> {
    let start = *idx;
    let close = chars[start..]
        .iter()
        .position(|&c| c == '}')
        .ok_or_else(|| "unterminated quantifier '{'".to_string())?
        + start;
    let inner: String = chars[start + 1..close].iter().collect();
    if inner.is_empty() {
        return Err("empty quantifier '{}'".to_string());
    }
    let quant = if let Some((lo_s, hi_s)) = inner.split_once(',') {
        let min = lo_s
            .trim()
            .parse::<usize>()
            .map_err(|_| format!("invalid quantifier '{{{inner}}}'"))?;
        let max = if hi_s.trim().is_empty() {
            None
        } else {
            let m = hi_s
                .trim()
                .parse::<usize>()
                .map_err(|_| format!("invalid quantifier '{{{inner}}}'"))?;
            if m < min {
                return Err(format!("invalid quantifier range '{{{inner}}}'"));
            }
            Some(m)
        };
        Quant {
            min,
            max,
            lazy: false,
        }
    } else {
        let n = inner
            .trim()
            .parse::<usize>()
            .map_err(|_| format!("invalid quantifier '{{{inner}}}'"))?;
        Quant {
            min: n,
            max: Some(n),
            lazy: false,
        }
    };
    *idx = close + 1;
    Ok(quant)
}

fn parse_quant(chars: &[char], idx: &mut usize) -> Result<Quant, String> {
    let mut quant = match chars.get(*idx) {
        Some('?') => {
            *idx += 1;
            Quant {
                min: 0,
                max: Some(1),
                lazy: false,
            }
        }
        Some('*') => {
            *idx += 1;
            Quant {
                min: 0,
                max: None,
                lazy: false,
            }
        }
        Some('+') => {
            *idx += 1;
            Quant {
                min: 1,
                max: None,
                lazy: false,
            }
        }
        Some('{') => parse_brace_quant(chars, idx)?,
        _ => {
            return Ok(Quant {
                min: 1,
                max: Some(1),
                lazy: false,
            });
        }
    };
    if chars.get(*idx) == Some(&'?') {
        *idx += 1;
        quant.lazy = true;
    }
    Ok(quant)
}

fn is_zero_width(atom: &Atom) -> bool {
    matches!(
        atom,
        Atom::WordBoundary | Atom::NonWordBoundary | Atom::StartAnchor | Atom::EndAnchor
    )
}

pub(crate) const MAX_REGEX_PATTERN_LEN: usize = 256;
pub(crate) const MAX_REGEX_GROUP_DEPTH: usize = 12;

fn parse_group(
    chars: &[char],
    idx: &mut usize,
    case_sensitive: bool,
    depth: usize,
) -> Result<Atom, String> {
    if depth >= MAX_REGEX_GROUP_DEPTH {
        return Err(format!(
            "regex group nesting exceeds limit ({MAX_REGEX_GROUP_DEPTH})"
        ));
    }
    if chars.get(*idx) == Some(&'?') {
        if chars.get(*idx + 1) == Some(&':') {
            *idx += 2;
        } else {
            return Err("unsupported group modifier '(?...)' in regex".to_string());
        }
    }
    let branches = parse_alternation(chars, idx, case_sensitive, true, depth + 1)?;
    if chars.get(*idx) != Some(&')') {
        return Err("unterminated group '(' in regex".to_string());
    }
    *idx += 1;
    Ok(Atom::Group(branches))
}

fn parse_branch_at(
    chars: &[char],
    idx: &mut usize,
    case_sensitive: bool,
    in_group: bool,
    depth: usize,
) -> Result<Branch, String> {
    let mut pieces = Vec::new();
    while *idx < chars.len() {
        let ch = chars[*idx];
        if ch == '|' || (in_group && ch == ')') {
            break;
        }
        if ch == ')' && !in_group {
            return Err("unmatched ')' in regex".to_string());
        }
        if matches!(ch, '*' | '+' | '?' | '{') {
            return Err(format!("dangling quantifier '{ch}' in regex"));
        }
        let atom = match ch {
            '.' => {
                *idx += 1;
                Atom::Any
            }
            '^' => {
                *idx += 1;
                Atom::StartAnchor
            }
            '$' => {
                *idx += 1;
                Atom::EndAnchor
            }
            '\\' => {
                *idx += 1;
                parse_escape_atom(chars, idx, case_sensitive)?
            }
            '[' => {
                *idx += 1;
                parse_class(chars, idx, case_sensitive)?
            }
            '(' => {
                *idx += 1;
                parse_group(chars, idx, case_sensitive, depth)?
            }
            other => {
                *idx += 1;
                Atom::Literal(fold_char(other, case_sensitive))
            }
        };
        let quant = if is_zero_width(&atom) {
            Quant {
                min: 1,
                max: Some(1),
                lazy: false,
            }
        } else {
            parse_quant(chars, idx)?
        };
        pieces.push(Piece { atom, quant });
    }
    Ok(Branch { pieces })
}

pub(crate) fn parse_alternation(
    chars: &[char],
    idx: &mut usize,
    case_sensitive: bool,
    in_group: bool,
    depth: usize,
) -> Result<Vec<Branch>, String> {
    let mut branches = Vec::new();
    loop {
        branches.push(parse_branch_at(
            chars,
            idx,
            case_sensitive,
            in_group,
            depth,
        )?);
        if chars.get(*idx) == Some(&'|') {
            *idx += 1;
        } else {
            break;
        }
    }
    Ok(branches)
}
