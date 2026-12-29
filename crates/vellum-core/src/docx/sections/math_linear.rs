//! The linear text of OMML nodes and the stacked pieces of their fractions.

use crate::docx::math::DocxMathItem;
use crate::docx::sections::math_text::Node;

/// Nesting beyond this is written on one line.
const MAX_STACK: usize = 6;
const RAISED_FROM: &str = "0123456789+-−=()abcdefghijklmnoprstuvwxyz";
const RAISED_TO: &str = "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁻⁼⁽⁾ᵃᵇᶜᵈᵉᶠᵍʰⁱʲᵏˡᵐⁿᵒᵖʳˢᵗᵘᵛʷˣʸᶻ";

pub(crate) fn linear(nodes: &[Node]) -> String {
    nodes.iter().map(linear_one).collect()
}

fn script(nodes: &[Node]) -> String {
    let text = linear(nodes);
    if text.chars().count() > 1 {
        format!("({text})")
    } else {
        text
    }
}

/// Whether `/` would bind to only part of the text (#2647).
fn has_top_operator(text: &str) -> bool {
    let mut depth = 0i32;
    text.chars().any(|c| {
        match c {
            '(' | '[' | '{' => depth += 1,
            ')' | ']' | '}' => depth -= 1,
            _ => return depth <= 0 && "+-−–±∓×÷·∗*/=≠≈<>≤≥→∪∩∧∨⊕⊗".contains(c),
        }
        false
    })
}

fn operand(nodes: &[Node]) -> String {
    let text = linear(nodes);
    let wrap = match nodes {
        [Node::Frac(..) | Node::Delimiter(..)] => false,
        _ => matches!(nodes.first(), Some(Node::Nary(..))) || has_top_operator(&text),
    };
    if wrap { format!("({text})") } else { text }
}

pub(crate) fn linear_one(node: &Node) -> String {
    match node {
        Node::Text(text) => text.clone(),
        // `¦` is the UnicodeMath "atop" sign (#2648).
        Node::Frac(num, den, bar) => {
            let mark = if *bar { '/' } else { '¦' };
            format!("({}{mark}{})", operand(num), operand(den))
        }
        Node::Script(base, sub, sup) => {
            let mut out = linear(base);
            for (mark, part) in [('_', sub), ('^', sup)] {
                if let Some(part) = part {
                    out.push(mark);
                    out.push_str(&script(part));
                }
            }
            out
        }
        // A degree on the baseline reads as a factor, so raise it or name it (#2650).
        Node::Radical(degree, body) => {
            let degree = degree.as_deref().map_or_else(String::new, linear);
            let degree = degree.trim();
            let raised: Option<String> = degree
                .chars()
                .map(|c| {
                    let at = RAISED_FROM.chars().position(|from| from == c)?;
                    RAISED_TO.chars().nth(at)
                })
                .collect();
            let body = linear(body);
            match raised {
                Some(raised) => format!("{raised}√({body})"),
                None => format!("root({degree},{body})"),
            }
        }
        Node::Delimiter([beg, end, sep], elements) => {
            if let ("(", ")", [only]) = (beg.as_str(), end.as_str(), elements.as_slice())
                && let [Node::Frac(num, den, false)] = only.as_slice()
            {
                return format!("C({},{})", linear(num), linear(den));
            }
            let inner: Vec<String> = elements.iter().map(|e| linear(e)).collect();
            format!("{beg}{}{end}", inner.join(sep))
        }
        Node::Nary(operator, sub, sup, body) => {
            let body = linear(body);
            let sub = sub.as_deref().map_or_else(String::new, linear);
            let sup = sup.as_deref().map_or_else(String::new, linear);
            match (sub.is_empty(), sup.is_empty()) {
                (false, false) => format!("{operator}({sub}…{sup}) {body}"),
                (false, true) => format!("{operator}_{sub} {body}"),
                (true, false) => format!("{operator}^{sup} {body}"),
                (true, true) => format!("{operator} {body}"),
            }
        }
        Node::Func(name, body) => format!("{}({})", linear(name), linear(body)),
    }
}

pub(crate) fn has_fraction(nodes: &[Node]) -> bool {
    nodes.iter().any(|node| match node {
        Node::Frac(..) => true,
        Node::Delimiter(_, elements) => elements.iter().any(|e| has_fraction(e)),
        Node::Nary(_, _, _, body) | Node::Func(_, body) | Node::Radical(_, body) => {
            has_fraction(body)
        }
        Node::Script(base, ..) => has_fraction(base),
        Node::Text(_) => false,
    })
}

fn push_item(items: &mut Vec<DocxMathItem>, item: DocxMathItem) {
    match (items.last_mut(), item) {
        (Some(DocxMathItem::Text(last)), DocxMathItem::Text(text)) => last.push_str(&text),
        (_, DocxMathItem::Text(text)) if text.is_empty() => {}
        (_, item) => items.push(item),
    }
}

/// The pieces that lay `nodes` out with their fractions stacked (#3406).
pub(crate) fn stack(nodes: &[Node], depth: usize, out: &mut Vec<DocxMathItem>) {
    for node in nodes {
        let one = std::slice::from_ref(node);
        if depth > MAX_STACK || !has_fraction(one) {
            push_item(out, DocxMathItem::Text(linear_one(node)));
            continue;
        }
        match node {
            Node::Frac(num, den, bar) => {
                let mut parts = [Vec::new(), Vec::new()];
                stack(num, depth + 1, &mut parts[0]);
                stack(den, depth + 1, &mut parts[1]);
                let [num, den] = parts;
                push_item(
                    out,
                    DocxMathItem::Frac {
                        num,
                        den,
                        bar: *bar,
                    },
                );
            }
            Node::Delimiter([beg, end, sep], elements) => {
                push_item(out, DocxMathItem::Text(beg.clone()));
                for (i, element) in elements.iter().enumerate() {
                    if i > 0 {
                        push_item(out, DocxMathItem::Text(sep.clone()));
                    }
                    stack(element, depth + 1, out);
                }
                push_item(out, DocxMathItem::Text(end.clone()));
            }
            // The linear text around the body, so that both read alike.
            Node::Nary(_, _, _, body) | Node::Func(_, body) | Node::Radical(_, body) => {
                let mut shell = node.clone();
                if let Node::Nary(_, _, _, inner) | Node::Func(_, inner) | Node::Radical(_, inner) =
                    &mut shell
                {
                    *inner = vec![Node::Text("\u{0}".to_string())];
                }
                let shell = linear_one(&shell);
                let (before, after) = shell.split_once('\u{0}').unwrap_or((&shell, ""));
                push_item(out, DocxMathItem::Text(before.to_string()));
                stack(body, depth + 1, out);
                push_item(out, DocxMathItem::Text(after.to_string()));
            }
            // Scripts of a fraction stay on one line.
            _ => push_item(out, DocxMathItem::Text(linear_one(node))),
        }
    }
}
