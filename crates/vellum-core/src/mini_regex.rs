//! Lightweight, zero-dependency Unicode regex matcher supporting literals, `.`,
//! `\d`, `\w`, `\s`, escapes, character classes `[abc]` / `[a-z]` / `[^...]`,
//! quantifiers (`*`, `+`, `?`), alternation (`|`), and anchors (`^`, `$`).

#[derive(Debug, Clone)]
enum Atom {
    Any,
    Literal(char),
    Digit,
    Word,
    Space,
    Class {
        negated: bool,
        ranges: Vec<(char, char)>,
    },
}

#[derive(Debug, Clone, Copy)]
enum Quant {
    Once,
    Optional,
    ZeroOrMore,
    OneOrMore,
}

#[derive(Debug, Clone)]
struct Piece {
    atom: Atom,
    quant: Quant,
}

#[derive(Debug, Clone)]
struct Branch {
    anchor_start: bool,
    anchor_end: bool,
    pieces: Vec<Piece>,
}

#[derive(Debug, Clone)]
pub struct MiniRegex {
    branches: Vec<Branch>,
    case_sensitive: bool,
}

fn fold_char(ch: char, case_sensitive: bool) -> char {
    if case_sensitive {
        ch
    } else {
        ch.to_lowercase().next().unwrap_or(ch)
    }
}

impl Atom {
    fn matches(&self, ch: char, case_sensitive: bool) -> bool {
        let c = fold_char(ch, case_sensitive);
        match self {
            Self::Any => ch != '\n',
            Self::Literal(expected) => c == *expected,
            Self::Digit => ch.is_ascii_digit(),
            Self::Word => ch.is_alphanumeric() || ch == '_',
            Self::Space => ch.is_whitespace(),
            Self::Class { negated, ranges } => {
                let hit = ranges.iter().any(|(lo, hi)| c >= *lo && c <= *hi);
                if *negated { !hit } else { hit }
            }
        }
    }
}

fn parse_escape(chars: &[char], idx: &mut usize, case_sensitive: bool) -> Option<Atom> {
    let ch = *chars.get(*idx)?;
    *idx += 1;
    Some(match ch {
        'd' => Atom::Digit,
        'w' => Atom::Word,
        's' => Atom::Space,
        other => Atom::Literal(fold_char(other, case_sensitive)),
    })
}

fn parse_class(chars: &[char], idx: &mut usize, case_sensitive: bool) -> Option<Atom> {
    let negated = chars.get(*idx) == Some(&'^');
    if negated {
        *idx += 1;
    }
    let mut ranges = Vec::new();
    while *idx < chars.len() && chars[*idx] != ']' {
        let start = if chars[*idx] == '\\' {
            *idx += 1;
            let escaped = *chars.get(*idx)?;
            *idx += 1;
            fold_char(escaped, case_sensitive)
        } else {
            let c = fold_char(chars[*idx], case_sensitive);
            *idx += 1;
            c
        };
        if chars.get(*idx) == Some(&'-') && chars.get(*idx + 1).is_some_and(|c| *c != ']') {
            *idx += 1;
            let end = fold_char(chars[*idx], case_sensitive);
            *idx += 1;
            ranges.push((start.min(end), start.max(end)));
        } else {
            ranges.push((start, start));
        }
    }
    if chars.get(*idx) != Some(&']') {
        return None;
    }
    *idx += 1;
    Some(Atom::Class { negated, ranges })
}

fn parse_branch(chars: &[char], case_sensitive: bool) -> Option<Branch> {
    let mut idx = 0;
    let anchor_start = chars.first() == Some(&'^');
    if anchor_start {
        idx += 1;
    }
    let mut anchor_end = false;
    let mut pieces = Vec::new();

    while idx < chars.len() {
        let ch = chars[idx];
        if ch == '$' && idx + 1 == chars.len() {
            anchor_end = true;
            break;
        }
        let atom = match ch {
            '.' => {
                idx += 1;
                Atom::Any
            }
            '\\' => {
                idx += 1;
                parse_escape(chars, &mut idx, case_sensitive)?
            }
            '[' => {
                idx += 1;
                parse_class(chars, &mut idx, case_sensitive)?
            }
            other => {
                idx += 1;
                Atom::Literal(fold_char(other, case_sensitive))
            }
        };
        let quant = match chars.get(idx) {
            Some('?') => {
                idx += 1;
                Quant::Optional
            }
            Some('*') => {
                idx += 1;
                Quant::ZeroOrMore
            }
            Some('+') => {
                idx += 1;
                Quant::OneOrMore
            }
            _ => Quant::Once,
        };
        pieces.push(Piece { atom, quant });
    }

    Some(Branch {
        anchor_start,
        anchor_end,
        pieces,
    })
}

fn split_alternation(pattern: &str) -> Vec<Vec<char>> {
    let mut branches = Vec::new();
    let mut current = Vec::new();
    let mut escaped = false;
    let mut in_class = false;

    for ch in pattern.chars() {
        if escaped {
            current.push(ch);
            escaped = false;
            continue;
        }
        match ch {
            '\\' => {
                escaped = true;
                current.push(ch);
            }
            '[' => {
                in_class = true;
                current.push(ch);
            }
            ']' => {
                in_class = false;
                current.push(ch);
            }
            '|' if !in_class => {
                branches.push(std::mem::take(&mut current));
            }
            _ => current.push(ch),
        }
    }
    branches.push(current);
    branches
}

fn match_pieces(
    pieces: &[Piece],
    haystack: &[char],
    pos: usize,
    anchor_end: bool,
    case_sensitive: bool,
) -> Option<usize> {
    let Some((first, rest)) = pieces.split_first() else {
        if anchor_end && pos != haystack.len() {
            return None;
        }
        return Some(pos);
    };

    match first.quant {
        Quant::Once => {
            let ch = *haystack.get(pos)?;
            if first.atom.matches(ch, case_sensitive) {
                match_pieces(rest, haystack, pos + 1, anchor_end, case_sensitive)
            } else {
                None
            }
        }
        Quant::Optional => {
            if let Some(&ch) = haystack.get(pos)
                && first.atom.matches(ch, case_sensitive)
                && let Some(end) = match_pieces(rest, haystack, pos + 1, anchor_end, case_sensitive)
            {
                return Some(end);
            }
            match_pieces(rest, haystack, pos, anchor_end, case_sensitive)
        }
        Quant::ZeroOrMore | Quant::OneOrMore => {
            let min = usize::from(matches!(first.quant, Quant::OneOrMore));
            let mut max = 0;
            while let Some(&ch) = haystack.get(pos + max) {
                if first.atom.matches(ch, case_sensitive) {
                    max += 1;
                } else {
                    break;
                }
            }
            for count in (min..=max).rev() {
                if let Some(end) =
                    match_pieces(rest, haystack, pos + count, anchor_end, case_sensitive)
                {
                    return Some(end);
                }
            }
            None
        }
    }
}

impl MiniRegex {
    pub fn compile(pattern: &str, case_sensitive: bool) -> Option<Self> {
        if pattern.is_empty() {
            return None;
        }
        let mut branches = Vec::new();
        for part in split_alternation(pattern) {
            branches.push(parse_branch(&part, case_sensitive)?);
        }
        Some(Self {
            branches,
            case_sensitive,
        })
    }

    pub fn find_all(&self, chars: &[char]) -> Vec<(usize, usize)> {
        let mut results = Vec::new();
        let mut pos = 0;
        while pos <= chars.len() {
            let mut best_end: Option<usize> = None;
            for branch in &self.branches {
                if branch.anchor_start && pos != 0 {
                    continue;
                }
                if let Some(end) = match_pieces(
                    &branch.pieces,
                    chars,
                    pos,
                    branch.anchor_end,
                    self.case_sensitive,
                ) && end > pos
                    && best_end.is_none_or(|prev| end > prev)
                {
                    best_end = Some(end);
                }
            }
            if let Some(end) = best_end {
                results.push((pos, end - pos));
                pos = end;
            } else {
                pos += 1;
            }
        }
        results
    }
}
