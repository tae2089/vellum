//! The private marks a header template carries for run formatting, pictures and paragraph
//! borders.

use std::collections::HashMap;
use std::fmt::Write as _;

use crate::docx::header_table::edges;
use crate::docx::sections::header_template::{attr_of, first_body, property, text_run};
use crate::docx::styles::w_attr;
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::find_attr;

/// `b;i;u;color;size` of the formatting a run states.
fn run_format(rpr: &str) -> String {
    let on = |tag| {
        property(rpr, tag).is_some_and(|p| {
            !matches!(
                w_attr(split_block(p).0, "val"),
                Some("0" | "false" | "off" | "none")
            )
        })
    };
    let flag = |tag| if on(tag) { "1" } else { "" };
    let color = attr_of(rpr, "color", "val")
        .filter(|c| c.len() == 6 && c.bytes().all(|b| b.is_ascii_hexdigit()))
        .map_or_else(String::new, str::to_ascii_lowercase);
    let size = attr_of(rpr, "sz", "val")
        .and_then(|v| v.parse::<u32>().ok())
        .map_or_else(String::new, |half| (f64::from(half) / 2.0).to_string());
    let spec = [flag("b"), flag("i"), flag("u"), &color, &size].join(";");
    if spec == ";;;;" { String::new() } else { spec }
}

/// A picture run becomes a mark with its part path and size in points.
fn picture_mark(run: &str, rels: &HashMap<String, SheetRel>) -> Option<String> {
    let blip = find_tag_blocks(run, "blip").into_iter().next()?;
    let id = find_attr(split_block(blip).0, "r:embed")?;
    let path = &rels.get(id)?.target;
    let extent = find_tag_blocks(run, "extent").into_iter().next()?;
    let points = |name| {
        find_attr(split_block(extent).0, name)
            .and_then(|v| v.parse::<f64>().ok())
            .filter(|v| v.is_finite())
            .map_or(0.0, |v| v / 12700.0)
    };
    // A floating picture keeps its anchor, so layout can place it outside the line.
    let floating = find_tag_blocks(run, "anchor")
        .into_iter()
        .next()
        .map_or_else(String::new, |anchor| {
            let open = anchor.find('>').map_or("", |i| &anchor[..=i]);
            let positions: String = ["positionH", "positionV"]
                .iter()
                .filter_map(|tag| property(anchor, tag))
                .collect();
            // The wrap is kept for layout, which makes room in the body for it (#3465).
            let wrap = ["wrapSquare", "wrapTight", "wrapThrough", "wrapTopAndBottom"]
                .iter()
                .find_map(|tag| property(anchor, tag))
                .unwrap_or("<wp:wrapNone/>");
            uri_component(&format!("{open}{positions}{wrap}</wp:anchor>"))
        });
    Some(text_run(&format!(
        "\u{E008}{path}|{}|{}|{floating}\u{E009}",
        points("cx"),
        points("cy")
    )))
}

/// `encodeURIComponent`.
fn uri_component(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            out.push(char::from(byte));
        } else {
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

pub(crate) fn mark_runs(xml: &str, rels: &HashMap<String, SheetRel>) -> String {
    let mut out = String::with_capacity(xml.len());
    let mut rest = xml;
    for run in find_tag_blocks(xml, "r") {
        let Some(at) = rest.find(run) else { continue };
        out.push_str(&rest[..at]);
        rest = &rest[at + run.len()..];
        if run.contains("<a:blip") {
            out.push_str(&picture_mark(run, rels).unwrap_or_else(|| run.to_string()));
            continue;
        }
        let format = run_format(first_body(run, "rPr"));
        // A field's number is drawn with the format of the run that opens it.
        let shown = !find_tag_blocks(run, "t").is_empty() || run.contains("fldChar");
        if format.is_empty() || !shown {
            out.push_str(run);
        } else {
            out.push_str(&text_run(&format!("\u{E005}{format}\u{E006}")));
            out.push_str(run);
            out.push_str(&text_run("\u{E005}\u{E006}"));
        }
    }
    out.push_str(rest);
    out
}

pub(crate) fn mark_paragraph_borders(xml: &str) -> String {
    let mut out = xml.to_string();
    for ppr in find_tag_blocks(xml, "pPr") {
        let lines = edges(first_body(ppr, "pBdr"), &["top", "bottom", "left", "right"]);
        if !lines.is_empty() {
            let mark = text_run(&format!("\u{E00A}|{}\u{E00B}", lines.join(",")));
            out = out.replacen(ppr, &format!("{ppr}{mark}"), 1);
        }
    }
    out
}
