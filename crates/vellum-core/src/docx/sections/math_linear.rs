//! The linear text of OMML nodes and the stacked pieces of their fractions.

use crate::docx::math::DocxMathItem;
use crate::docx::sections::math_text::Node;

/// Nesting beyond this is written on one line.
const MAX_STACK: usize = 6;
const RAISED_FROM: &str = "0123456789+-−=()abcdefghijklmnoprstuvwxyz";
const RAISED_TO: &str = "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁻⁼⁽⁾ᵃᵇᶜᵈᵉᶠᵍʰⁱʲᵏˡᵐⁿᵒᵖʳˢᵗᵘᵛʷˣʸᶻ";

pub(crate) struct LinearFragment {
    pub(crate) text: String,
    pub(crate) source: Option<usize>,
}

fn generated(text: impl Into<String>) -> LinearFragment {
    LinearFragment {
        text: text.into(),
        source: None,
    }
}

fn join(fragments: &[LinearFragment]) -> String {
    fragments.iter().map(|part| part.text.as_str()).collect()
}

pub(crate) fn linear(nodes: &[Node]) -> String {
    join(&linear_fragments(nodes))
}

pub(crate) fn linear_fragments(nodes: &[Node]) -> Vec<LinearFragment> {
    nodes.iter().flat_map(linear_node).collect()
}

pub(crate) fn trim_fragments(mut fragments: Vec<LinearFragment>) -> Vec<LinearFragment> {
    let Some(first) = fragments
        .iter()
        .position(|part| !part.text.trim().is_empty())
    else {
        return Vec::new();
    };
    let last = fragments
        .iter()
        .rposition(|part| !part.text.trim().is_empty())
        .unwrap_or(first);
    fragments.truncate(last + 1);
    let mut fragments = fragments.split_off(first);
    if let Some(first) = fragments.first_mut() {
        let prefix = first.text.len() - first.text.trim_start().len();
        first.text.drain(..prefix);
    }
    if let Some(last) = fragments.last_mut() {
        last.text.truncate(last.text.trim_end().len());
    }
    fragments
}

fn surrounded(before: &str, mut parts: Vec<LinearFragment>, after: &str) -> Vec<LinearFragment> {
    parts.insert(0, generated(before));
    parts.push(generated(after));
    parts
}

fn script(nodes: &[Node]) -> Vec<LinearFragment> {
    let parts = linear_fragments(nodes);
    if join(&parts).chars().nth(1).is_some() {
        surrounded("(", parts, ")")
    } else {
        parts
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

fn operand(nodes: &[Node]) -> Vec<LinearFragment> {
    let parts = linear_fragments(nodes);
    let wrap = match nodes {
        [Node::Frac(..) | Node::Delimiter(..)] => false,
        _ => matches!(nodes.first(), Some(Node::Nary(..))) || has_top_operator(&join(&parts)),
    };
    if wrap {
        surrounded("(", parts, ")")
    } else {
        parts
    }
}

fn radical(degree: Option<&[Node]>, body: &[Node]) -> Vec<LinearFragment> {
    let degree = trim_fragments(linear_fragments(degree.unwrap_or(&[])));
    let raised: Option<Vec<_>> = degree
        .iter()
        .map(|part| {
            let text: String = part
                .text
                .chars()
                .map(|c| {
                    let at = RAISED_FROM.chars().position(|from| from == c)?;
                    RAISED_TO.chars().nth(at)
                })
                .collect::<Option<_>>()?;
            Some(LinearFragment {
                text,
                source: part.source,
            })
        })
        .collect();
    let out = linear_fragments(body);
    if let Some(mut raised) = raised {
        raised.extend(surrounded("√(", out, ")"));
        return raised;
    }
    let mut plain = vec![generated("root(")];
    plain.extend(degree);
    plain.push(generated(","));
    plain.extend(out);
    plain.push(generated(")"));
    plain
}

fn delimiter(marks: &[String; 3], elements: &[Vec<Node>]) -> Vec<LinearFragment> {
    let [beg, end, sep] = marks;
    if let ("(", ")", [only]) = (beg.as_str(), end.as_str(), elements)
        && let [Node::Frac(num, den, false)] = only.as_slice()
    {
        let mut args = linear_fragments(num);
        args.push(generated(","));
        args.extend(linear_fragments(den));
        return surrounded("C(", args, ")");
    }
    let mut parts = vec![generated(beg.as_str())];
    for (index, element) in elements.iter().enumerate() {
        if index != 0 {
            parts.push(generated(sep.as_str()));
        }
        parts.extend(linear_fragments(element));
    }
    parts.push(generated(end.as_str()));
    parts
}

fn nary(
    operator: &str,
    sub: Option<&[Node]>,
    sup: Option<&[Node]>,
    body: &[Node],
) -> Vec<LinearFragment> {
    let sub = linear_fragments(sub.unwrap_or(&[]));
    let sup = linear_fragments(sup.unwrap_or(&[]));
    let mut parts = vec![generated(operator)];
    match (join(&sub).is_empty(), join(&sup).is_empty()) {
        (false, false) => {
            parts.extend(surrounded("(", sub, "…"));
            parts.extend(sup);
            parts.push(generated(")"));
        }
        (false, true) => {
            parts.push(generated("_"));
            parts.extend(sub);
        }
        (true, false) => {
            parts.push(generated("^"));
            parts.extend(sup);
        }
        (true, true) => {}
    }
    parts.push(generated(" "));
    parts.extend(linear_fragments(body));
    parts
}

fn linear_node(node: &Node) -> Vec<LinearFragment> {
    match node {
        Node::Text(text) => vec![generated(text)],
        Node::Run(text, source) => vec![LinearFragment {
            text: text.clone(),
            source: Some(*source),
        }],
        // `¦` is the UnicodeMath "atop" sign (#2648).
        Node::Frac(num, den, bar) => {
            let mut parts = operand(num);
            parts.push(generated(if *bar { "/" } else { "¦" }));
            parts.extend(operand(den));
            surrounded("(", parts, ")")
        }
        Node::Script(base, sub, sup) => {
            let mut out = linear_fragments(base);
            for (mark, part) in [("_", sub), ("^", sup)] {
                if let Some(part) = part {
                    out.push(generated(mark));
                    out.extend(script(part));
                }
            }
            out
        }
        Node::Radical(degree, body) => radical(degree.as_deref(), body),
        Node::Delimiter(marks, elements) => delimiter(marks, elements),
        Node::Nary(operator, sub, sup, body) => {
            nary(operator, sub.as_deref(), sup.as_deref(), body)
        }
        Node::Func(name, body) => {
            let mut parts = linear_fragments(name);
            parts.extend(surrounded("(", linear_fragments(body), ")"));
            parts
        }
    }
}

fn linear_one(node: &Node) -> String {
    join(&linear_node(node))
}

pub(crate) fn has_fraction(nodes: &[Node]) -> bool {
    nodes.iter().any(|node| match node {
        Node::Frac(..) => true,
        Node::Delimiter(_, elements) => elements.iter().any(|e| has_fraction(e)),
        Node::Nary(_, _, _, body) | Node::Func(_, body) | Node::Radical(_, body) => {
            has_fraction(body)
        }
        Node::Script(base, ..) => has_fraction(base),
        Node::Text(_) | Node::Run(..) => false,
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
