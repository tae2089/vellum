//! DOCX OMML math (`m:oMath`) as linear text, with fractions to stack (#3406, #1522).

use serde::Serialize;

use crate::docx::hansi::build_run_style;
use crate::docx::sections::math_linear::{
    LinearFragment, has_fraction, linear, linear_fragments, stack, trim_fragments,
};
use crate::docx::sections::math_text::{Node, Parser, SEQUENCE, direct_math_children, has_tag};
use crate::docx::style_props::DocxStyleDef;
use crate::docx::styles::parse_rpr_style;
use crate::docx::types::{DocxRun, DocxRunStyle};
use crate::pptx::theme::split_block;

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

fn run_of(text: String, style: DocxRunStyle) -> DocxRun {
    DocxRun {
        text,
        style,
        hyperlink: None,
        tooltip: None,
        bookmarks: None,
        footnote_ref_id: None,
        endnote_ref_id: None,
    }
}

fn formatted(def: &DocxStyleDef, rpr: &str) -> DocxRunStyle {
    let mut def = def.clone();
    def.apply_rpr_over(&parse_rpr_style(rpr));
    build_run_style(&def, None, None)
}

/// One run for each part that stands on its own, the ones with a fraction carrying how to
/// stack it.
fn stacked(body: &str, def: &DocxStyleDef, budget: &mut usize) -> Vec<DocxRun> {
    let mut parser = Parser {
        budget,
        runs: Vec::new(),
    };
    let mut out = Vec::new();
    for (local, blk) in direct_math_children(body) {
        if !SEQUENCE.contains(&local) {
            continue;
        }
        parser.runs.clear();
        let nodes: Vec<Node> = parser.node(local, blk, 1).into_iter().collect();
        let text = linear(&nodes);
        if text.is_empty() {
            continue;
        }
        if !has_fraction(&nodes) {
            out.extend(style_fragments(linear_fragments(&nodes), &parser.runs, def));
            continue;
        }
        let rpr = parser.runs.first().map_or("<w:i/>", String::as_str);
        let mut style = formatted(def, rpr);
        let mut items = Vec::new();
        stack(&nodes, 0, &mut items);
        style.math = Some(items);
        out.push(run_of(text, style));
    }
    out
}

/// Keep the formula-wide color and neighboring font metrics for structural characters.
fn style_fragments(
    fragments: Vec<LinearFragment>,
    sources: &[String],
    def: &DocxStyleDef,
) -> Vec<DocxRun> {
    let default = formatted(def, "<w:i/>");
    let styles: Vec<_> = sources.iter().map(|rpr| formatted(def, rpr)).collect();
    let mut last_style = fragments
        .iter()
        .find_map(|part| part.source.and_then(|index| styles.get(index)))
        .unwrap_or(&default);
    let mixed_colors = styles.iter().any(|style| style.color != last_style.color);
    let mut runs: Vec<DocxRun> = Vec::new();
    for part in fragments {
        if part.text.is_empty() {
            continue;
        }
        let source = part.source.and_then(|index| styles.get(index));
        if let Some(source) = source {
            last_style = source;
        }
        let mut style = last_style.clone();
        if source.is_none() && mixed_colors {
            style.color.clone_from(&default.color);
        }
        if let Some(previous) = runs.last_mut()
            && previous.style == style
        {
            previous.text.push_str(&part.text);
        } else {
            runs.push(run_of(part.text, style));
        }
    }
    runs
}

fn segmented(body: &str, def: &DocxStyleDef, budget: &mut usize) -> Vec<DocxRun> {
    let mut parser = Parser {
        budget,
        runs: Vec::new(),
    };
    let nodes = parser.sequence(body, 1);
    style_fragments(trim_fragments(linear_fragments(&nodes)), &parser.runs, def)
}

/// The runs of an `<m:oMath>`: with fractions, or its own colors, sizes or letter styles
/// (#2651), ordinary formatted runs; otherwise one italic run.
#[must_use]
pub(crate) fn parse_omml_runs(
    omath_xml: &str,
    def: &DocxStyleDef,
    decode_budget: &mut usize,
) -> Vec<DocxRun> {
    let body = split_block(omath_xml).1;
    let own = ["w:color", "w:sz", "m:nor", "m:scr", "m:sty"];
    let runs = if has_tag(body, "m:f") {
        stacked(body, def, decode_budget)
    } else if own.iter().any(|name| has_tag(body, name)) {
        segmented(body, def, decode_budget)
    } else {
        Vec::new()
    };
    if !runs.is_empty() {
        return runs;
    }
    let mut parser = Parser {
        budget: decode_budget,
        runs: Vec::new(),
    };
    let text = linear(&parser.sequence(body, 1)).trim().to_string();
    let style = DocxRunStyle {
        italic: true,
        ..DocxRunStyle::default()
    };
    (!text.is_empty())
        .then(|| run_of(text, style))
        .into_iter()
        .collect()
}
