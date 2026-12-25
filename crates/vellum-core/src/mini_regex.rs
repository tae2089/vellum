//! Lightweight, zero-dependency Unicode regex matcher supporting literals, `.`,
//! `\d`/`\D`, `\w`/`\W`, `\s`/`\S`, `\b`/`\B`, escapes, character classes with escapes,
//! quantifiers (`*`, `+`, `?`, `{n}`, `{n,}`, `{n,m}`), groups `(...)`/`(?:...)`,
//! alternation (`|`), and multiline anchors (`^`, `$`).

use crate::mini_regex_parse::{
    Atom, Branch, ClassItem, MAX_REGEX_PATTERN_LEN, Piece, Quant, fold_char, parse_alternation,
};

pub const MAX_REGEX_STEPS: usize = 200_000;

fn tick_step(steps: &mut usize) -> Result<(), String> {
    *steps = steps.saturating_add(1);
    if *steps > MAX_REGEX_STEPS {
        return Err(format!("regex step limit exceeded ({MAX_REGEX_STEPS})"));
    }
    Ok(())
}

#[derive(Debug, Clone)]
pub struct MiniRegex {
    branches: Vec<Branch>,
    case_sensitive: bool,
}

fn is_word_char(ch: char) -> bool {
    ch.is_alphanumeric() || ch == '_'
}

fn is_word_boundary(haystack: &[char], pos: usize) -> bool {
    let left = pos > 0 && is_word_char(haystack[pos - 1]);
    let right = pos < haystack.len() && is_word_char(haystack[pos]);
    left != right
}

fn matches_class_item(item: &ClassItem, raw: char, folded: char) -> bool {
    match item {
        ClassItem::Range(lo, hi) => folded >= *lo && folded <= *hi,
        ClassItem::Digit => raw.is_ascii_digit(),
        ClassItem::NonDigit => !raw.is_ascii_digit(),
        ClassItem::Word => is_word_char(raw),
        ClassItem::NonWord => !is_word_char(raw),
        ClassItem::Space => raw.is_whitespace(),
        ClassItem::NonSpace => !raw.is_whitespace(),
    }
}

fn matches_char_atom(atom: &Atom, ch: char, case_sensitive: bool) -> bool {
    let c = fold_char(ch, case_sensitive);
    match atom {
        Atom::Any => ch != '\n',
        Atom::Literal(expected) => c == *expected,
        Atom::Digit => ch.is_ascii_digit(),
        Atom::NonDigit => !ch.is_ascii_digit(),
        Atom::Word => is_word_char(ch),
        Atom::NonWord => !is_word_char(ch),
        Atom::Space => ch.is_whitespace(),
        Atom::NonSpace => !ch.is_whitespace(),
        Atom::Class { negated, items } => {
            let hit = items.iter().any(|it| matches_class_item(it, ch, c));
            if *negated { !hit } else { hit }
        }
        Atom::WordBoundary
        | Atom::NonWordBoundary
        | Atom::StartAnchor
        | Atom::EndAnchor
        | Atom::Group(_) => false,
    }
}

fn match_zero_width(atom: &Atom, haystack: &[char], pos: usize) -> Option<bool> {
    match atom {
        Atom::WordBoundary => Some(is_word_boundary(haystack, pos)),
        Atom::NonWordBoundary => Some(!is_word_boundary(haystack, pos)),
        Atom::StartAnchor => Some(pos == 0 || haystack[pos - 1] == '\n'),
        Atom::EndAnchor => Some(pos == haystack.len() || haystack[pos] == '\n'),
        _ => None,
    }
}

#[allow(clippy::too_many_arguments)]
fn match_group_repeat(
    branches: &[Branch],
    quant: Quant,
    done: usize,
    rest: &[Piece],
    haystack: &[char],
    pos: usize,
    case_sensitive: bool,
    steps: &mut usize,
) -> Result<Option<usize>, String> {
    tick_step(steps)?;
    let limit = quant.max.unwrap_or(haystack.len().saturating_add(1));
    if done < limit {
        for branch in branches {
            if let Some(mid) = match_pieces(&branch.pieces, haystack, pos, case_sensitive, steps)? {
                // Guard against zero-length infinite loops.
                if mid > pos {
                    if let Some(end) = match_group_repeat(
                        branches,
                        quant,
                        done + 1,
                        rest,
                        haystack,
                        mid,
                        case_sensitive,
                        steps,
                    )? {
                        return Ok(Some(end));
                    }
                } else if done + 1 >= quant.min
                    && let Some(end) = match_pieces(rest, haystack, pos, case_sensitive, steps)?
                {
                    return Ok(Some(end));
                }
            }
        }
    }
    if done >= quant.min {
        return match_pieces(rest, haystack, pos, case_sensitive, steps);
    }
    Ok(None)
}

fn match_pieces(
    pieces: &[Piece],
    haystack: &[char],
    pos: usize,
    case_sensitive: bool,
    steps: &mut usize,
) -> Result<Option<usize>, String> {
    tick_step(steps)?;
    let Some((first, rest)) = pieces.split_first() else {
        return Ok(Some(pos));
    };
    if let Some(ok) = match_zero_width(&first.atom, haystack, pos) {
        return if ok {
            match_pieces(rest, haystack, pos, case_sensitive, steps)
        } else {
            Ok(None)
        };
    }
    if let Atom::Group(branches) = &first.atom {
        return match_group_repeat(
            branches,
            first.quant,
            0,
            rest,
            haystack,
            pos,
            case_sensitive,
            steps,
        );
    }
    let min = first.quant.min;
    let max_limit = first
        .quant
        .max
        .unwrap_or(haystack.len().saturating_sub(pos));
    let mut max = 0usize;
    while max < max_limit {
        let Some(&ch) = haystack.get(pos + max) else {
            break;
        };
        if matches_char_atom(&first.atom, ch, case_sensitive) {
            max += 1;
        } else {
            break;
        }
    }
    if max < min {
        return Ok(None);
    }
    for count in (min..=max).rev() {
        if let Some(end) = match_pieces(rest, haystack, pos + count, case_sensitive, steps)? {
            return Ok(Some(end));
        }
    }
    Ok(None)
}

impl MiniRegex {
    pub fn try_compile(pattern: &str, case_sensitive: bool) -> Result<Self, String> {
        if pattern.is_empty() {
            return Err("empty regex pattern".to_string());
        }
        let chars: Vec<char> = pattern.chars().collect();
        if chars.len() > MAX_REGEX_PATTERN_LEN {
            return Err(format!(
                "regex pattern exceeds length limit ({MAX_REGEX_PATTERN_LEN})"
            ));
        }
        let mut idx = 0;
        let branches = parse_alternation(&chars, &mut idx, case_sensitive, false, 0)?;
        if idx != chars.len() {
            return Err(format!("unexpected trailing syntax at index {idx}"));
        }
        Ok(Self {
            branches,
            case_sensitive,
        })
    }

    #[allow(dead_code)]
    pub fn compile(pattern: &str, case_sensitive: bool) -> Option<Self> {
        Self::try_compile(pattern, case_sensitive).ok()
    }

    pub fn try_find_all(&self, chars: &[char]) -> Result<Vec<(usize, usize)>, String> {
        let mut results = Vec::new();
        let mut steps = 0usize;
        let mut pos = 0;
        while pos <= chars.len() {
            let mut best_end: Option<usize> = None;
            for branch in &self.branches {
                if let Some(end) =
                    match_pieces(&branch.pieces, chars, pos, self.case_sensitive, &mut steps)?
                    && end > pos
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
        Ok(results)
    }

    #[allow(dead_code)]
    pub fn find_all(&self, chars: &[char]) -> Vec<(usize, usize)> {
        self.try_find_all(chars).unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_overlong_and_deeply_nested_patterns() {
        let long = "a".repeat(MAX_REGEX_PATTERN_LEN + 1);
        assert!(MiniRegex::try_compile(&long, true).is_err());

        let deep = format!("{}a{}", "(".repeat(15), ")".repeat(15));
        assert!(MiniRegex::try_compile(&deep, true).is_err());
    }

    #[test]
    fn aborts_catastrophic_backtracking_within_step_limit() {
        let re = MiniRegex::try_compile("(a|aa)+b", true).expect("valid pattern");
        let input: Vec<char> = format!("{}c", "a".repeat(35)).chars().collect();
        let err = re.try_find_all(&input).expect_err("must hit step limit");
        assert!(err.contains("step limit"));
    }
}
