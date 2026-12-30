//! Office Math in slide text: the one line reading, and the stacked form of fractions (#3406).

use crate::docx::math::DocxMathItem as MathItem;
use crate::docx::sections::math_text::argument_hidden;
use crate::pptx::text::xml::{attr, body, child, children, decode};
use crate::xlsx::drawing_anchor::find_tag_blocks;

const MAX_DEPTH: usize = 32;
/// Nesting of fractions beyond this is written on one line.
const MAX_STACK: usize = 6;

pub(crate) enum Node {
    Run(String),
    Fraction {
        bar: bool,
        num: Vec<Node>,
        den: Vec<Node>,
    },
    Sup(Vec<Node>, Vec<Node>),
    Sub(Vec<Node>, Vec<Node>),
    SubSup(Vec<Node>, Vec<Node>, Vec<Node>),
    Radical {
        degree: Vec<Node>,
        body: Vec<Node>,
    },
    Delimiter {
        begin: String,
        end: String,
        sep: String,
        elements: Vec<Vec<Node>>,
    },
    Nary {
        operator: String,
        sub: Vec<Node>,
        sup: Vec<Node>,
        body: Vec<Node>,
    },
    Func(Vec<Node>, Vec<Node>),
    Unsupported {
        tag: String,
        text: String,
    },
}

fn run_text(xml: &str) -> String {
    find_tag_blocks(xml, "t")
        .into_iter()
        .map(|t| decode(body(t)))
        .collect()
}

fn property(xml: &str, parent: &str, name: &str, fallback: &str) -> String {
    child(xml, parent)
        .and_then(|p| child(body(p), name))
        .and_then(|b| attr(b, "m:val"))
        .unwrap_or_else(|| fallback.to_string())
}

fn part(xml: &str, name: &str, depth: usize) -> Vec<Node> {
    child(xml, name).map_or_else(Vec::new, |b| sequence(body(b), depth + 1))
}

fn node(name: &str, inner: &str, depth: usize) -> Option<Node> {
    let p = |part_name: &str| part(inner, part_name, depth);
    let visible_part = |name, properties, hide| {
        if argument_hidden(properties, hide) {
            Vec::new()
        } else {
            p(name)
        }
    };
    Some(match name {
        "r" => Node::Run(Some(run_text(inner)).filter(|t| !t.is_empty())?),
        "f" => Node::Fraction {
            bar: property(inner, "fPr", "type", "bar") != "noBar",
            num: p("num"),
            den: p("den"),
        },
        "sSup" => Node::Sup(p("e"), p("sup")),
        "sSub" => Node::Sub(p("e"), p("sub")),
        "sSubSup" => Node::SubSup(p("e"), p("sub"), p("sup")),
        "rad" => Node::Radical {
            degree: visible_part("deg", child(inner, "radPr").map_or("", body), "degHide"),
            body: p("e"),
        },
        "d" => Node::Delimiter {
            begin: property(inner, "dPr", "begChr", "("),
            end: property(inner, "dPr", "endChr", ")"),
            sep: property(inner, "dPr", "sepChr", "|"),
            elements: children(inner)
                .into_iter()
                .filter(|(n, _)| *n == "e")
                .map(|(_, e)| sequence(body(e), depth + 1))
                .collect(),
        },
        "nary" => {
            let properties = child(inner, "naryPr").map_or("", body);
            Node::Nary {
                operator: property(inner, "naryPr", "chr", "∫"),
                sub: visible_part("sub", properties, "subHide"),
                sup: visible_part("sup", properties, "supHide"),
                body: p("e"),
            }
        }
        "func" => Node::Func(p("fName"), p("e")),
        "eqArr" | "m" | "box" | "borderBox" | "groupChr" | "phant" | "limLow" | "limUpp"
        | "acc" | "bar" | "sPre" => Node::Unsupported {
            tag: format!("m:{name}"),
            text: run_text(inner).trim().to_string(),
        },
        _ => return None,
    })
}

fn sequence(xml: &str, depth: usize) -> Vec<Node> {
    if depth > MAX_DEPTH {
        return Vec::new();
    }
    children(xml)
        .into_iter()
        .filter_map(|(name, block)| node(name, body(block), depth))
        .collect()
}

/// The nodes of one `m:oMath` element.
pub(crate) fn parse(omath: &str) -> Vec<Node> {
    sequence(body(omath), 1)
}

fn top_level_operator(text: &str) -> bool {
    let mut depth = 0i32;
    text.chars().any(|c| {
        if "([{".contains(c) {
            depth = depth.saturating_add(1);
        } else if ")]}".contains(c) {
            depth = depth.saturating_sub(1);
        }
        depth <= 0 && "+-−–±∓×÷·∗*/=≠≈<>≤≥→∪∩∧∨⊕⊗".contains(c)
    })
}

/// A fraction operand is wrapped whenever `/` would otherwise bind to only part of it.
fn operand(nodes: &[Node]) -> String {
    let text = plain(nodes);
    match nodes {
        [Node::Fraction { .. } | Node::Delimiter { .. }] => text,
        [Node::Nary { .. }, ..] => format!("({text})"),
        _ if top_level_operator(&text) => format!("({text})"),
        _ => text,
    }
}

fn script(nodes: &[Node]) -> String {
    let text = plain(nodes);
    if text.chars().count() > 1 {
        format!("({text})")
    } else {
        text
    }
}

/// A degree on the baseline reads as a factor (`3√x`), so it is raised or named.
fn radical(degree: &[Node], inner: &[Node]) -> String {
    let from = "0123456789+-−=()abcdefghijklmnoprstuvwxyz";
    let to: Vec<char> = "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁻⁼⁽⁾ᵃᵇᶜᵈᵉᶠᵍʰⁱʲᵏˡᵐⁿᵒᵖʳˢᵗᵘᵛʷˣʸᶻ"
        .chars()
        .collect();
    let degree = plain(degree).trim().to_string();
    let raised: Option<String> = degree
        .chars()
        .map(|c| {
            from.chars()
                .position(|f| f == c)
                .and_then(|i| to.get(i).copied())
        })
        .collect();
    let inner = plain(inner);
    match raised {
        Some(raised) => format!("{raised}√({inner})"),
        None => format!("root({degree},{inner})"),
    }
}

fn delimiter(begin: &str, end: &str, sep: &str, elements: &[Vec<Node>]) -> String {
    if begin == "("
        && end == ")"
        && let [only] = elements
        && let [
            Node::Fraction {
                bar: false,
                num,
                den,
            },
        ] = only.as_slice()
    {
        return format!("C({},{})", plain(num), plain(den));
    }
    let inner: Vec<String> = elements.iter().map(|e| plain(e)).collect();
    format!("{begin}{}{end}", inner.join(sep))
}

fn nary(operator: &str, sub: &[Node], sup: &[Node], inner: &[Node]) -> String {
    let (sub, sup, inner) = (plain(sub), plain(sup), plain(inner));
    match (sub.is_empty(), sup.is_empty()) {
        (false, false) => format!("{operator}({sub}…{sup}) {inner}"),
        (false, true) => format!("{operator}_{sub} {inner}"),
        (true, false) => format!("{operator}^{sup} {inner}"),
        (true, true) => format!("{operator} {inner}"),
    }
}

fn one(node: &Node) -> String {
    match node {
        Node::Run(text) => text.clone(),
        Node::Fraction { bar, num, den } => {
            let sign = if *bar { "/" } else { "¦" };
            format!("({}{sign}{})", operand(num), operand(den))
        }
        Node::Sup(base, up) => format!("{}^{}", plain(base), script(up)),
        Node::Sub(base, down) => format!("{}_{}", plain(base), script(down)),
        Node::SubSup(base, down, up) => {
            format!("{}_{}^{}", plain(base), script(down), script(up))
        }
        Node::Radical { degree, body } => radical(degree, body),
        Node::Delimiter {
            begin,
            end,
            sep,
            elements,
        } => delimiter(begin, end, sep, elements),
        Node::Nary {
            operator,
            sub,
            sup,
            body,
        } => nary(operator, sub, sup, body),
        Node::Func(name, inner) => format!("{}({})", plain(name), plain(inner)),
        Node::Unsupported { tag, text } if text.is_empty() => {
            format!("[unsupported math: {tag}]")
        }
        Node::Unsupported { tag, text } => format!("[unsupported math: {tag}: {text}]"),
    }
}

pub(crate) fn plain(nodes: &[Node]) -> String {
    nodes.iter().map(one).collect()
}

pub(crate) fn has_fraction(nodes: &[Node]) -> bool {
    nodes.iter().any(|node| match node {
        Node::Fraction { .. } => true,
        Node::Delimiter { elements, .. } => elements.iter().any(|e| has_fraction(e)),
        Node::Nary { body, .. } | Node::Radical { body, .. } | Node::Func(_, body) => {
            has_fraction(body)
        }
        Node::Sup(base, _) | Node::Sub(base, _) | Node::SubSup(base, ..) => has_fraction(base),
        _ => false,
    })
}

fn push(out: &mut Vec<MathItem>, piece: MathItem) {
    match (out.last_mut(), piece) {
        (_, MathItem::Text(text)) if text.is_empty() => {}
        (Some(MathItem::Text(last)), MathItem::Text(text)) => last.push_str(&text),
        (_, piece) => out.push(piece),
    }
}

/// The linear text around the body of `node`, so that both readings look alike.
fn around(node: &Node, inner: &[Node], depth: usize, out: &mut Vec<MathItem>) {
    let marker = vec![Node::Run("\u{0}".to_string())];
    let shell = match node {
        Node::Nary {
            operator, sub, sup, ..
        } => nary(operator, sub, sup, &marker),
        Node::Radical { degree, .. } => radical(degree, &marker),
        Node::Func(name, _) => format!("{}(\u{0})", plain(name)),
        _ => one(node),
    };
    let (before, after) = shell.split_once('\u{0}').unwrap_or((&shell, ""));
    push(out, MathItem::Text(before.to_string()));
    stack(inner, depth + 1, out);
    push(out, MathItem::Text(after.to_string()));
}

/// The pieces that lay `nodes` out with their fractions stacked.
pub(crate) fn stack(nodes: &[Node], depth: usize, out: &mut Vec<MathItem>) {
    for node in nodes {
        if depth > MAX_STACK || !has_fraction(std::slice::from_ref(node)) {
            push(out, MathItem::Text(one(node)));
            continue;
        }
        match node {
            Node::Fraction { bar, num, den } => {
                let (mut top, mut bottom) = (Vec::new(), Vec::new());
                stack(num, depth + 1, &mut top);
                stack(den, depth + 1, &mut bottom);
                out.push(MathItem::Frac {
                    num: top,
                    den: bottom,
                    bar: *bar,
                });
            }
            Node::Delimiter {
                begin,
                end,
                sep,
                elements,
            } => {
                push(out, MathItem::Text(begin.clone()));
                for (i, element) in elements.iter().enumerate() {
                    if i > 0 {
                        push(out, MathItem::Text(sep.clone()));
                    }
                    stack(element, depth + 1, out);
                }
                push(out, MathItem::Text(end.clone()));
            }
            Node::Nary { body, .. } | Node::Radical { body, .. } | Node::Func(_, body) => {
                around(node, body, depth, out);
            }
            _ => push(out, MathItem::Text(one(node))),
        }
    }
}
