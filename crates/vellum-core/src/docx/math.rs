//! DOCX OMML math (`m:oMath`) as linear text, with fractions to stack (#3406, #1522).

use serde::Serialize;

use crate::docx::hansi::build_run_style;
use crate::docx::sections::math_linear::{has_fraction, linear, stack};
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
        let rpr = parser
            .runs
            .first()
            .map_or("<w:i/>", |(_, rpr)| rpr.as_str());
        let mut style = formatted(def, rpr);
        if has_fraction(&nodes) {
            let mut items = Vec::new();
            stack(&nodes, 0, &mut items);
            style.math = Some(items);
        }
        out.push(run_of(text, style));
    }
    out
}

/// Cuts the linear formula where each math run's text starts; brackets and operators belong
/// to the run before them, leading ones to the first.
fn segmented(body: &str, def: &DocxStyleDef, budget: &mut usize) -> Vec<DocxRun> {
    let mut parser = Parser {
        budget,
        runs: Vec::new(),
    };
    let nodes = parser.sequence(body, 1);
    let text = linear(&nodes);
    let text = text.trim();
    let mut starts: Vec<(usize, &str)> = Vec::new();
    let mut cursor = 0;
    for (part, rpr) in &parser.runs {
        let Some(at) = text[cursor..].find(part.as_str()).map(|at| cursor + at) else {
            continue;
        };
        cursor = at + part.len();
        if starts.last().is_none_or(|(_, last)| *last != rpr.as_str()) {
            starts.push((at, rpr));
        }
    }
    let ends = starts.iter().skip(1).map(|(at, _)| *at).chain([text.len()]);
    starts
        .iter()
        .zip(ends)
        .enumerate()
        .map(|(i, ((at, rpr), end))| {
            let from = if i == 0 { 0 } else { *at };
            run_of(text[from..end].to_string(), formatted(def, rpr))
        })
        .collect()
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
