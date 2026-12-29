//! DOCX OMML math (`m:oMath`) parser with stacked fractions (#3406, #1522).

use std::fmt::Write;

use serde::Serialize;

use crate::docx::styles::parse_rpr_style;
use crate::docx::types::{DocxRun, DocxRunStyle};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::{decode_entities_bounded, find_attr};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(untagged)]
pub enum DocxMathItem {
    Text(String),
    Frac {
        num: Vec<DocxMathItem>,
        den: Vec<DocxMathItem>,
        bar: bool,
    },
}

#[derive(Debug, Clone)]
enum MathSeg {
    Plain(String),
    Boxed {
        text: String,
        items: Vec<DocxMathItem>,
    },
}

fn direct_math_children(xml: &str) -> Vec<(&str, &str)> {
    let mut out = Vec::new();
    let mut cursor = 0usize;
    while cursor < xml.len() {
        let Some(rel) = xml[cursor..].find('<') else {
            break;
        };
        let start = cursor + rel;
        if xml[start..].starts_with("</") || xml[start..].starts_with("<?") {
            cursor = xml[start..].find('>').map_or(xml.len(), |g| start + g + 1);
            continue;
        }
        if xml[start..].starts_with("<!--") {
            cursor = xml[start..]
                .find("-->")
                .map_or(xml.len(), |g| start + g + 3);
            continue;
        }
        let Some(gt) = xml[start..].find('>') else {
            break;
        };
        let head = &xml[start + 1..start + gt];
        let full = head
            .split(|c: char| c.is_ascii_whitespace() || c == '/')
            .next()
            .unwrap_or("");
        let local = full.rsplit(':').next().unwrap_or(full);
        if head.ends_with('/') {
            out.push((local, &xml[start..=start + gt]));
            cursor = start + gt + 1;
            continue;
        }
        let open_pat = format!("<{full}");
        let close_pat = format!("</{full}>");
        let mut depth = 1usize;
        let mut scan = start + gt + 1;
        let mut end = xml.len();
        while depth > 0 && scan < xml.len() {
            let next_o = xml[scan..].find(&open_pat).map(|i| scan + i);
            let next_c = xml[scan..].find(&close_pat).map(|i| scan + i);
            match (next_o, next_c) {
                (Some(o), Some(c)) if o < c => {
                    let after = xml.as_bytes().get(o + open_pat.len()).copied();
                    if matches!(after, Some(b' ' | b'\t' | b'\r' | b'\n' | b'>' | b'/')) {
                        let o_gt = xml[o..].find('>').map_or(xml.len(), |g| o + g);
                        if !xml[o..o_gt].ends_with('/') {
                            depth += 1;
                        }
                        scan = o_gt + 1;
                    } else {
                        scan = o + open_pat.len();
                    }
                }
                (_, Some(c)) => {
                    depth -= 1;
                    if depth == 0 {
                        end = c + close_pat.len();
                        break;
                    }
                    scan = c + close_pat.len();
                }
                _ => break,
            }
        }
        out.push((local, &xml[start..end]));
        cursor = end;
    }
    out
}

fn push_text_item(items: &mut Vec<DocxMathItem>, text: &str) {
    if text.is_empty() {
        return;
    }
    if let Some(DocxMathItem::Text(last)) = items.last_mut() {
        last.push_str(text);
    } else {
        items.push(DocxMathItem::Text(text.to_string()));
    }
}

fn has_frac(items: &[DocxMathItem]) -> bool {
    items.iter().any(|i| matches!(i, DocxMathItem::Frac { .. }))
}

fn child_body<'a>(xml: &'a str, local: &str) -> &'a str {
    direct_math_children(xml)
        .into_iter()
        .find(|(k, _)| *k == local)
        .map_or("", |(_, b)| split_block(b).1)
}

fn wrap_atom(s: &str) -> String {
    if s.chars()
        .any(|c| matches!(c, '+' | '-' | '*' | '/' | ' ' | '='))
    {
        format!("({s})")
    } else {
        s.to_string()
    }
}

#[allow(clippy::too_many_lines)]
fn eval_omml(xml: &str, decode_budget: &mut usize) -> (String, Vec<DocxMathItem>) {
    let mut text = String::new();
    let mut items = Vec::new();
    for (local, blk) in direct_math_children(xml) {
        let body = split_block(blk).1;
        match local {
            "r" => {
                for t in find_tag_blocks(body, "t") {
                    let raw = split_block(t).1;
                    let decoded = decode_entities_bounded(raw, decode_budget)
                        .unwrap_or_else(|_| raw.to_string());
                    text.push_str(&decoded);
                    push_text_item(&mut items, &decoded);
                }
            }
            "f" => {
                let fpr = child_body(body, "fPr");
                let bar = find_tag_blocks(fpr, "type")
                    .into_iter()
                    .next()
                    .and_then(|t| {
                        let a = split_block(t).0;
                        find_attr(a, "m:val").or_else(|| find_attr(a, "val"))
                    })
                    != Some("noBar");
                let (nt, ni) = eval_omml(child_body(body, "num"), decode_budget);
                let (dt, di) = eval_omml(child_body(body, "den"), decode_budget);
                if bar {
                    let _ = write!(text, "({}/{})", wrap_atom(&nt), wrap_atom(&dt));
                } else {
                    let _ = write!(text, "C({nt},{dt})");
                }
                items.push(DocxMathItem::Frac {
                    num: ni,
                    den: di,
                    bar,
                });
            }
            "d" => {
                let dpr = child_body(body, "dPr");
                let beg = find_tag_blocks(dpr, "begChr")
                    .into_iter()
                    .next()
                    .and_then(|t| find_attr(split_block(t).0, "m:val"))
                    .unwrap_or("(");
                let end = find_tag_blocks(dpr, "endChr")
                    .into_iter()
                    .next()
                    .and_then(|t| find_attr(split_block(t).0, "m:val"))
                    .unwrap_or(")");
                let inner_e = child_body(body, "e");
                let (et, ei) = eval_omml(inner_e, decode_budget);
                // Match binomial `C(n,k)` directly without double parens.
                let is_single_nobar =
                    ei.len() == 1 && matches!(&ei[0], DocxMathItem::Frac { bar: false, .. });
                if is_single_nobar {
                    text.push_str(&et);
                } else {
                    text.push_str(beg);
                    text.push_str(&et);
                    text.push_str(end);
                }
                push_text_item(&mut items, beg);
                items.extend(ei);
                push_text_item(&mut items, end);
            }
            "rad" => {
                let (dt, di) = eval_omml(child_body(body, "deg"), decode_budget);
                let (et, ei) = eval_omml(child_body(body, "e"), decode_budget);
                let prefix = if dt.is_empty() {
                    "√(".to_string()
                } else {
                    format!("{dt}√(")
                };
                text.push_str(&prefix);
                text.push_str(&et);
                text.push(')');
                push_text_item(&mut items, &prefix);
                if !di.is_empty() && !dt.is_empty() {
                    // Degree already encoded in prefix text for layout box.
                }
                items.extend(ei);
                push_text_item(&mut items, ")");
            }
            "sSup" => {
                let (et, ei) = eval_omml(child_body(body, "e"), decode_budget);
                let (st, si) = eval_omml(child_body(body, "sup"), decode_budget);
                text.push_str(&et);
                text.push('^');
                text.push_str(&st);
                items.extend(ei);
                push_text_item(&mut items, "^");
                items.extend(si);
            }
            "sSub" => {
                let (et, ei) = eval_omml(child_body(body, "e"), decode_budget);
                let (st, si) = eval_omml(child_body(body, "sub"), decode_budget);
                text.push_str(&et);
                text.push('_');
                text.push_str(&st);
                items.extend(ei);
                push_text_item(&mut items, "_");
                items.extend(si);
            }
            "sSubSup" => {
                let (et, ei) = eval_omml(child_body(body, "e"), decode_budget);
                let (lower_t, lower_i) = eval_omml(child_body(body, "sub"), decode_budget);
                let (upper_t, upper_i) = eval_omml(child_body(body, "sup"), decode_budget);
                text.push_str(&et);
                text.push('_');
                text.push_str(&lower_t);
                text.push('^');
                text.push_str(&upper_t);
                items.extend(ei);
                push_text_item(&mut items, "_");
                items.extend(lower_i);
                push_text_item(&mut items, "^");
                items.extend(upper_i);
            }
            "fPr" | "dPr" | "radPr" | "sSupPr" | "sSubPr" | "sSubSupPr" | "naryPr" | "rPr" => {}
            _ => {
                let (ct, ci) = eval_omml(body, decode_budget);
                text.push_str(&ct);
                items.extend(ci);
            }
        }
    }
    (text, items)
}

fn push_plain(segs: &mut Vec<MathSeg>, s: &str) {
    if s.is_empty() {
        return;
    }
    if let Some(MathSeg::Plain(last)) = segs.last_mut() {
        last.push_str(s);
    } else {
        segs.push(MathSeg::Plain(s.to_string()));
    }
}

/// Parses an `<m:oMath>` element into one or more italicized runs (splitting out stacked fractions).
#[must_use]
pub(crate) fn parse_omml_runs(
    omath_xml: &str,
    base_style: &DocxRunStyle,
    decode_budget: &mut usize,
) -> Vec<DocxRun> {
    let body = split_block(omath_xml).1;
    let mut segs: Vec<MathSeg> = Vec::new();
    for (local, blk) in direct_math_children(body) {
        let (t, items) = eval_omml(blk, decode_budget);
        if t.is_empty() {
            continue;
        }
        if local != "r" && has_frac(&items) {
            segs.push(MathSeg::Boxed { text: t, items });
        } else {
            push_plain(&mut segs, &t);
        }
    }
    let first_rpr = find_tag_blocks(body, "rPr")
        .into_iter()
        .next()
        .map(|b| parse_rpr_style(split_block(b).1));
    segs.into_iter()
        .map(|seg| {
            let mut st = base_style.clone();
            st.italic = true;
            if let Some(rp) = &first_rpr {
                if let Some(c) = &rp.color {
                    st.color.clone_from(c);
                }
                if let Some(b) = rp.bold {
                    st.bold = b;
                }
                if let Some(f) = &rp.font_family {
                    st.font_family.clone_from(f);
                }
                if let Some(sz) = rp.font_size {
                    st.font_size = sz;
                }
            }
            let text = match seg {
                MathSeg::Plain(s) => s,
                MathSeg::Boxed { text, items } => {
                    st.math = Some(items);
                    text
                }
            };
            DocxRun {
                text,
                style: st,
                hyperlink: None,
                tooltip: None,
                bookmarks: None,
                footnote_ref_id: None,
                endnote_ref_id: None,
            }
        })
        .collect()
}
