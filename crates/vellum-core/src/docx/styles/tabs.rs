//! Tab stops of paragraphs and styles.

use std::collections::BTreeMap;

use crate::docx::style_props::DocxStyleTab;
use crate::docx::styles::{parse_measure, w_attr};
use crate::docx::types::DocxTabStop;
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;

pub(crate) fn parse_tabs(ppr_body: &str) -> Vec<DocxStyleTab> {
    let Some(tabs_blk) = find_tag_blocks(ppr_body, "tabs").into_iter().next() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for tb in find_tag_blocks(split_block(tabs_blk).1, "tab") {
        let a = split_block(tb).0;
        let val = w_attr(a, "val").map_or_else(|| "left".to_string(), str::to_ascii_lowercase);
        let Some(pos_pt) = w_attr(a, "pos")
            .and_then(|raw| parse_measure(raw, 20.0))
            .map(|v| v / 20.0)
            .filter(|v| *v > 0.0 && val != "num")
        else {
            continue;
        };
        let clear = val == "clear";
        let bar = (val == "bar").then_some(true);
        let align = match val.as_str() {
            "center" | "right" | "decimal" => val,
            _ => "left".to_string(),
        };
        let leader = w_attr(a, "leader").and_then(|raw| {
            let name = match raw.to_ascii_lowercase().as_str() {
                "middledot" => "middleDot",
                "dot" => "dot",
                "hyphen" => "hyphen",
                "underscore" => "underscore",
                "heavy" => "heavy",
                _ => return None,
            };
            Some(name.to_string())
        });
        out.push(DocxStyleTab {
            clear,
            stop: DocxTabStop {
                bar,
                pos_pt,
                align,
                leader,
            },
        });
    }
    out
}

pub(crate) fn merge_style_tabs(base: &[DocxStyleTab], over: &[DocxStyleTab]) -> Vec<DocxStyleTab> {
    #[allow(clippy::cast_possible_truncation)]
    let key = |p: f64| (p * 100.0).round() as i64;
    let mut map: BTreeMap<i64, DocxStyleTab> = BTreeMap::new();
    for t in base {
        map.insert(key(t.stop.pos_pt), t.clone());
    }
    for t in over {
        let k = key(t.stop.pos_pt);
        if t.clear {
            map.remove(&k);
        } else {
            map.insert(k, t.clone());
        }
    }
    map.into_values().collect()
}

pub(crate) fn finalize_tabs(tabs: &[DocxStyleTab]) -> Option<Vec<DocxTabStop>> {
    let mut out: Vec<DocxTabStop> = tabs
        .iter()
        .filter(|t| !t.clear)
        .map(|t| t.stop.clone())
        .collect();
    if out.is_empty() {
        return None;
    }
    out.sort_by(|a, b| {
        a.pos_pt
            .partial_cmp(&b.pos_pt)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    Some(out)
}
