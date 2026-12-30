//! Section settings the renderer reads beyond size and margins: grid, border styles, unequal
//! columns, note numbering and what `settings.xml` sets for every section.

use crate::docx::DocxBlock;
use crate::docx::page_types::{BorderSettings, BorderSide, DocxColumn, DocxPageSetup};
use crate::docx::styles::{parse_toggle, w_attr};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;

/// Attributes and body of the first `tag` element.
fn first<'a>(xml: &'a str, tag: &str) -> Option<(&'a str, &'a str)> {
    find_tag_blocks(xml, tag)
        .into_iter()
        .next()
        .map(split_block)
}

/// A twips value, or an `ST_UniversalMeasure` such as `2.54cm`, in points.
pub(crate) fn measure_pt(attrs: &str, key: &str) -> Option<f64> {
    let raw = w_attr(attrs, key)?.trim();
    let split = raw.len().saturating_sub(2);
    let unit = raw.get(split..).and_then(|unit| match unit {
        "mm" => Some(72.0 / 25.4),
        "cm" => Some(72.0 / 2.54),
        "in" => Some(72.0),
        "pt" => Some(1.0),
        "pc" | "pi" => Some(12.0),
        _ => None,
    });
    let value = match unit {
        Some(scale) => raw[..split].trim().parse::<f64>().ok()? * scale,
        None => raw.parse::<f64>().ok()? / 20.0,
    };
    value.is_finite().then_some(value)
}

/// Page dimensions and margins shared by section rendering and floating-table placement.
pub(crate) fn section_page_geometry(sect: &str) -> DocxPageSetup {
    let mut ps = DocxPageSetup::default();
    let positive = |a: &str, key| measure_pt(a, key).filter(|v| *v > 0.0);
    if let Some((a, _)) = first(sect, "pgSz") {
        ps.width_pt = positive(a, "w").unwrap_or(ps.width_pt);
        ps.height_pt = positive(a, "h").unwrap_or(ps.height_pt);
        if w_attr(a, "orient").is_some_and(|o| o.eq_ignore_ascii_case("landscape"))
            && ps.width_pt < ps.height_pt
        {
            std::mem::swap(&mut ps.width_pt, &mut ps.height_pt);
        }
    }
    if let Some((a, _)) = first(sect, "pgMar") {
        ps.margin_top = positive(a, "top").unwrap_or(ps.margin_top);
        ps.margin_right = positive(a, "right").unwrap_or(ps.margin_right);
        ps.margin_bottom = positive(a, "bottom").unwrap_or(ps.margin_bottom);
        ps.margin_left = positive(a, "left").unwrap_or(ps.margin_left);
        ps.gutter_pt = positive(a, "gutter");
        ps.margin_left += ps.gutter_pt.unwrap_or(0.0);
        ps.header_distance = measure_pt(a, "header").filter(|&v| v >= 0.0);
        ps.footer_distance = measure_pt(a, "footer").filter(|&v| v >= 0.0);
    }
    ps
}

/// `w:cols` with `w:equalWidth="0"`: each column's width and the space after it.
pub(crate) fn unequal_columns(cols: &str) -> Option<Vec<DocxColumn>> {
    let (attrs, body) = split_block(cols);
    if !matches!(
        w_attr(attrs, "equalWidth"),
        Some("0" | "false" | "off" | "none")
    ) {
        return None;
    }
    let points = |a: &str, key| measure_pt(a, key).filter(|v| *v > 0.0).unwrap_or(0.0);
    let columns: Vec<DocxColumn> = find_tag_blocks(body, "col")
        .into_iter()
        .map(|col| {
            let a = split_block(col).0;
            DocxColumn {
                width: points(a, "w"),
                space: points(a, "space"),
            }
        })
        .collect();
    (columns.len() >= 2).then_some(columns)
}

/// What `w:pgBorders` says beyond color and width (#2509).
fn border_settings(sect: &str) -> Option<BorderSettings> {
    let (attrs, body) = first(sect, "pgBorders")?;
    let side = |tag| {
        first(body, tag).map(|(a, _)| BorderSide {
            style: w_attr(a, "val").unwrap_or("single").to_string(),
            space: w_attr(a, "space").map(|s| s.parse().unwrap_or(0.0)),
        })
    };
    Some(BorderSettings {
        offset_from: w_attr(attrs, "offsetFrom").unwrap_or("text").to_string(),
        sides: [side("top"), side("bottom"), side("left"), side("right")].into(),
        display: w_attr(attrs, "display").map(str::to_string),
    })
}

/// A setting of `w:footnotePr`/`w:endnotePr`: the section's, else the document's (#2611).
fn note_value<'a>(sect: &'a str, settings: &'a str, kind: &str, tag: &str) -> Option<&'a str> {
    [sect, settings].into_iter().find_map(|xml| {
        let (_, props) = first(xml, kind)?;
        w_attr(first(props, tag)?.0, "val")
    })
}

fn note_settings(ps: &mut DocxPageSetup, sect: &str, settings: &str) {
    let read = |kind, tag| note_value(sect, settings, kind, tag);
    let start = |kind| {
        read(kind, "numStart")
            .and_then(|v| v.parse::<usize>().ok())
            .filter(|n| *n > 0)
    };
    ps.footnote_start = start("footnotePr");
    ps.endnote_start = start("endnotePr");
    let restart = read("footnotePr", "numRestart");
    ps.footnote_restart = (restart == Some("eachSect")).then_some(true);
    ps.footnote_each_page = (restart == Some("eachPage")).then_some(true);
    ps.footnote_beneath_text = (read("footnotePr", "pos") == Some("beneathText")).then_some(true);
}

/// Marks a section with its grid, border styles, note numbering and the document settings.
pub(crate) fn apply_section_settings(ps: &mut DocxPageSetup, sect: &str, settings: &str) {
    ps.border_settings = border_settings(sect);
    if let Some((a, _)) = first(sect, "docGrid")
        && w_attr(a, "type").is_some_and(|t| t != "default")
    {
        ps.line_pitch = measure_pt(a, "linePitch").filter(|v| *v > 0.0);
    }
    note_settings(ps, sect, settings);
    if parse_toggle(settings, "mirrorMargins") == Some(true) {
        ps.mirror_margins = Some(true);
    }
    let compat = first(settings, "compat").map_or("", |(_, body)| body);
    if parse_toggle(compat, "adjustLineHeightInTable") == Some(true) {
        ps.table_grid = Some(true);
    }
    // The binding gutter binds along the top instead (#3451).
    if parse_toggle(settings, "gutterAtTop") == Some(true) {
        let gutter = ps.gutter_pt.unwrap_or(0.0);
        ps.margin_left -= gutter;
        ps.margin_top += gutter;
        ps.gutter_pt = ps.gutter_pt.map(|_| 0.0);
    }
}

/// `w:defaultTabStop` in points; Word's half inch when the settings name none.
pub(crate) fn default_tab_stop_pt(settings_xml: Option<&str>) -> f64 {
    settings_xml
        .and_then(|xml| find_tag_blocks(xml, "defaultTabStop").into_iter().next())
        .and_then(|tab| measure_pt(split_block(tab).0, "val"))
        .filter(|v| *v > 0.0)
        .unwrap_or(36.0)
}

/// Even and odd pages take their own headers in every section when the settings say so.
pub(crate) fn apply_even_and_odd(
    settings_xml: Option<&str>,
    page_setup: &mut DocxPageSetup,
    blocks: &mut [DocxBlock],
) {
    if !settings_xml.is_some_and(|s| s.contains("evenAndOddHeaders")) {
        return;
    }
    let breaks = blocks.iter_mut().filter_map(|block| match block {
        DocxBlock::SectionBreak(brk) => Some(&mut brk.page_setup),
        _ => None,
    });
    for setup in std::iter::once(page_setup).chain(breaks) {
        setup.headers.different_odd_even = Some(true);
        setup.footers.different_odd_even = Some(true);
    }
}
