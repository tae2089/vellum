use std::collections::HashMap;

use crate::pptx::bullets::PptxLevelStyle;
use crate::pptx::table_types::PptxRunOverride;
use crate::pptx::text::parse_table_paragraphs;
use crate::pptx::text::xml::{attrs, body, child, children, flag};
use crate::pptx::theme::{PptxThemeColors, resolve_drawing_color};
use crate::pptx::types::PptxParagraph;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::find_attr;

fn has_run_text(kind: &str, run: &str) -> bool {
    (kind == "fld"
        && find_attr(attrs(run), "type").is_some_and(|s| s.eq_ignore_ascii_case("slidenum")))
        || child(body(run), "t").is_some_and(|text| !body(text).is_empty())
}

pub(crate) fn table_run_overrides(
    content: &str,
    inherited: &PptxLevelStyle,
    theme: &PptxThemeColors,
) -> Vec<PptxRunOverride> {
    let base = PptxRunOverride {
        has_bold: inherited.bold.is_some(),
        has_color: inherited.color.is_some(),
        has_font_size: inherited.font_size.is_some(),
    };
    let mut last = base;
    let mut overrides = Vec::new();
    for (kind, run) in children(content) {
        if kind == "br" {
            overrides.push(last);
        } else if matches!(kind, "r" | "fld") && has_run_text(kind, run) {
            let props = child(body(run), "rPr");
            let header = props.map_or("", attrs);
            let inner = props.map_or("", body);
            let own_color =
                child(inner, "solidFill").and_then(|b| resolve_drawing_color(body(b), theme));
            last = PptxRunOverride {
                has_bold: base.has_bold || flag(find_attr(header, "b")).is_some(),
                has_color: base.has_color || own_color.is_some(),
                has_font_size: base.has_font_size
                    || find_attr(header, "sz")
                        .and_then(|s| s.parse::<u32>().ok())
                        .is_some_and(|n| n > 0),
            };
            overrides.push(last);
        }
    }
    overrides
}

pub(super) fn parse_cell_paragraphs(
    cell: &str,
    theme: &PptxThemeColors,
    rels: &HashMap<String, SheetRel>,
) -> (String, Vec<PptxParagraph>, Vec<Vec<PptxRunOverride>>) {
    let (paragraphs, overrides) = parse_table_paragraphs(cell, theme, rels);
    let text = paragraphs
        .iter()
        .map(|p| p.text.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    (text, paragraphs, overrides)
}
