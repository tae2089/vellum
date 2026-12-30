//! Worksheet drawing parser (`xl/drawings/drawing*.xml`): images, shapes, charts (#3874).

use std::collections::HashMap;

use serde_json::{Map, Value};

use crate::xlsx::chart_part::{read_chart_part, read_part_rels};
use crate::xlsx::drawing_anchor::{
    AnchorGeom, compute_max_anchor_row, find_tag_blocks, keep_anchor_for_sheet,
    parse_anchor_geom_with_sheet,
};
use crate::xlsx::drawing_group::{Group, hidden_starts};
use crate::xlsx::drawing_shape::{parse_picture_style, shape_part};
use crate::xlsx::smartart::read_saved_xlsx_smartart;
use crate::xlsx::types::XlsxSheetModel;
use crate::xlsx::zip::{ZipEntryMeta, ZipReadBudget, read_zip_entry_text};
use crate::xlsx_stream::{XLSX_MAX_COLS, XLSX_MAX_ROWS};
use crate::xml_stream::{XmlStreamTokenizer, XmlToken, find_attr, local_name};

fn find_blip_embed_rid(pic_xml: &str) -> Option<String> {
    let Ok(mut tok) = XmlStreamTokenizer::new(pic_xml) else {
        return None;
    };
    while let Ok(Some(token)) = tok.next_token() {
        if let XmlToken::StartElement {
            name,
            attrs_raw: attrs,
            ..
        } = token
            && local_name(name) == "blip"
        {
            return find_attr(attrs, "r:embed")
                .or_else(|| find_attr(attrs, "embed"))
                .map(ToString::to_string);
        }
    }
    None
}

fn find_chart_rid_or_smartart(anchor_xml: &str) -> (Option<String>, bool) {
    let mut smartart = false;
    let Ok(mut tok) = XmlStreamTokenizer::new(anchor_xml) else {
        return (None, false);
    };
    while let Ok(Some(token)) = tok.next_token() {
        if let XmlToken::StartElement {
            name,
            attrs_raw: attrs,
            ..
        } = token
        {
            match local_name(name) {
                "chart" => {
                    if let Some(id) = find_attr(attrs, "r:id").or_else(|| find_attr(attrs, "id")) {
                        return (Some(id.to_string()), false);
                    }
                }
                "graphicData" => {
                    if let Some(uri) = find_attr(attrs, "uri")
                        && uri.contains("diagram")
                    {
                        smartart = true;
                    }
                }
                "relIds" => smartart = true,
                _ => {}
            }
        }
    }
    (None, smartart)
}

pub(crate) fn find_entry<'a>(entries: &'a [ZipEntryMeta], path: &str) -> Option<&'a ZipEntryMeta> {
    entries.iter().find(|e| e.name.eq_ignore_ascii_case(path))
}

/// A chart needs a few cells of room when its anchor has no end of its own.
fn chart_geom(geom: &AnchorGeom) -> AnchorGeom {
    let mut out = geom.clone();
    if out.to_col_off_px.is_none() {
        let far = out.to_col.max(out.from_col + 2);
        out.to_col = far.min(i64::from(XLSX_MAX_COLS - 1));
    }
    if out.to_row_off_px.is_none() {
        let far = out.to_row.max(out.from_row + 4);
        out.to_row = far.min(i64::from(XLSX_MAX_ROWS - 1));
    }
    out
}

fn chart_placeholder(label: &str) -> Map<String, Value> {
    let mut out = Map::new();
    out.insert("chart".into(), Value::Null);
    out.insert("fallbackLabel".into(), Value::String(label.into()));
    out
}

fn filter_and_expand(
    items: Vec<(AnchorGeom, Value)>,
    sheet: &mut XlsxSheetModel,
    label: &str,
    max_row: u32,
    expand: bool,
    warnings: &mut Vec<String>,
) -> Option<Vec<Value>> {
    let sheet_name = sheet.name.clone();
    let kept: Vec<Value> = items
        .into_iter()
        .filter(|(g, _)| keep_anchor_for_sheet(&sheet_name, g, label, max_row, warnings))
        .map(|(g, v)| {
            if expand {
                #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                {
                    sheet.rows = sheet.rows.max((g.to_row + 1) as u32);
                    sheet.cols = sheet.cols.max((g.to_col + 1) as u32);
                }
            }
            v
        })
        .collect();
    (!kept.is_empty()).then_some(kept)
}

fn anchored(geom: AnchorGeom, mut fields: Map<String, Value>) -> (AnchorGeom, Value) {
    geom.write_into(&mut fields);
    (geom, Value::Object(fields))
}

struct AnchorObjects<'a> {
    drawing_xml: &'a str,
    images: &'a mut Vec<(AnchorGeom, Value)>,
    shapes: &'a mut Vec<(AnchorGeom, Value)>,
    warnings: &'a mut Vec<String>,
}

impl AnchorObjects<'_> {
    /// Collects the pictures and shapes of one anchor, also those in its group.
    fn collect(
        &mut self,
        anchor_xml: &str,
        geom: &AnchorGeom,
        draw_rels: &HashMap<String, String>,
        entries: &[ZipEntryMeta],
    ) {
        let hidden = hidden_starts(anchor_xml);
        // Blocks are slices of the anchor, so their addresses tell where they start.
        let is_hidden = |block: &str| {
            hidden.contains(&(block.as_ptr() as usize - anchor_xml.as_ptr() as usize))
        };
        let group_xml = find_tag_blocks(anchor_xml, "grpSp").into_iter().next();
        if group_xml.is_some_and(is_hidden) {
            return;
        }
        let scope = group_xml.unwrap_or(anchor_xml);
        let pics = find_tag_blocks(scope, "pic");
        let sps = find_tag_blocks(scope, "sp");
        let group = group_xml.map(|xml| Group::read(xml, pics.len() + sps.len()));
        let place = |block: &str, index: usize| match &group {
            Some(group) => group.member(geom, block, index),
            None => geom.clone(),
        };
        for (index, pic) in pics.iter().enumerate() {
            if is_hidden(pic) {
                continue;
            }
            let Some(rid) = find_blip_embed_rid(pic) else {
                self.warnings
                    .push("Embedded worksheet image is missing relationship ID.".into());
                continue;
            };
            let Some(path) = draw_rels
                .get(&rid)
                .filter(|path| find_entry(entries, path).is_some())
            else {
                let missing = draw_rels.get(&rid).unwrap_or(&rid);
                self.warnings
                    .push(format!("Embedded worksheet image missing: {missing}"));
                continue;
            };
            let mut fields = Map::new();
            fields.insert("mediaPath".into(), Value::String(path.clone()));
            fields.insert("style".into(), parse_picture_style(pic, draw_rels));
            self.images.push(anchored(place(pic, index), fields));
        }
        for (index, sp) in sps.iter().enumerate() {
            if !is_hidden(sp) {
                let fields = shape_part(self.drawing_xml, sp, draw_rels, entries);
                self.shapes
                    .push(anchored(place(sp, pics.len() + index), fields));
            }
        }
        if pics.is_empty() && sps.is_empty() && !find_tag_blocks(scope, "cxnSp").is_empty() {
            let msg = "Sheet contains an unsupported connector drawing object.";
            if !self.warnings.iter().any(|w| w == msg) {
                self.warnings.push(msg.into());
            }
        }
    }
}

/// Parses a worksheet's `<drawing r:id="..."/>` part into `sheet.images`, `sheet.shapes`, and `sheet.charts`.
#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
pub fn apply_sheet_drawing(
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    drawing_path: &str,
    sheet: &mut XlsxSheetModel,
    theme_slots: &[String],
    warnings: &mut Vec<String>,
    zip_budget: &mut ZipReadBudget,
) {
    let Some(draw_entry) = find_entry(entries, drawing_path) else {
        warnings.push(format!("Drawing XML missing: {drawing_path}"));
        return;
    };
    let Ok(draw_xml) = read_zip_entry_text(bytes, draw_entry, zip_budget) else {
        return;
    };
    let draw_rels: HashMap<String, String> =
        read_part_rels(bytes, entries, drawing_path, zip_budget)
            .into_iter()
            .map(|(id, rel)| (id, rel.target))
            .collect();

    let mut anchors: Vec<(&str, bool)> = Vec::new();
    for a in find_tag_blocks(&draw_xml, "twoCellAnchor") {
        anchors.push((a, false));
    }
    for a in find_tag_blocks(&draw_xml, "oneCellAnchor") {
        anchors.push((a, false));
    }
    for a in find_tag_blocks(&draw_xml, "absoluteAnchor") {
        anchors.push((a, true));
    }

    let max_row = compute_max_anchor_row(sheet);
    let mut images: Vec<(AnchorGeom, Value)> = Vec::new();
    let mut shapes: Vec<(AnchorGeom, Value)> = Vec::new();
    let mut charts: Vec<(AnchorGeom, Value)> = Vec::new();

    for (anchor_xml, is_abs) in anchors {
        let geom = parse_anchor_geom_with_sheet(anchor_xml, is_abs, Some(sheet));
        if !geom.within_excel_bounds() {
            warnings.push(format!(
                "Drawing object skipped: anchor position (col {}..{}, row {}..{}) exceeds Excel limits ({XLSX_MAX_COLS} cols, {XLSX_MAX_ROWS} rows).",
                geom.from_col + 1,
                geom.to_col + 1,
                geom.from_row + 1,
                geom.to_row + 1
            ));
            continue;
        }
        let (chart_rid, smartart) = find_chart_rid_or_smartart(anchor_xml);
        if smartart {
            let smart_shapes = read_saved_xlsx_smartart(
                bytes,
                entries,
                anchor_xml,
                &geom,
                &draw_rels,
                theme_slots,
                zip_budget,
            );
            if smart_shapes.is_empty() {
                let msg = "SmartArt diagrams are not supported and are shown as placeholders in this workbook.";
                if !warnings.iter().any(|w| w == msg) {
                    warnings.push(msg.into());
                }
                charts.push(anchored(
                    chart_geom(&geom),
                    chart_placeholder("Unsupported SmartArt"),
                ));
            } else {
                shapes.extend(smart_shapes);
            }
        } else if let Some(rid) = chart_rid {
            let path = draw_rels.get(&rid);
            let part = path.and_then(|path| read_chart_part(bytes, entries, path, zip_budget));
            let fields = part.unwrap_or_else(|| {
                let missing = path.unwrap_or(&rid);
                warnings.push(format!("Embedded chart missing: {missing}"));
                chart_placeholder("Chart unavailable")
            });
            charts.push(anchored(chart_geom(&geom), fields));
        }
        let mut objects = AnchorObjects {
            drawing_xml: &draw_xml,
            images: &mut images,
            shapes: &mut shapes,
            warnings,
        };
        objects.collect(anchor_xml, &geom, &draw_rels, entries);
    }

    let expand_charts = sheet.chart_sheet != Some(true);
    sheet.charts = filter_and_expand(charts, sheet, "chart", max_row, expand_charts, warnings);
    sheet.images = filter_and_expand(images, sheet, "image", max_row, true, warnings);
    // Shapes without anything to paint are dropped later, so they do not widen the sheet here.
    sheet.shapes = filter_and_expand(shapes, sheet, "shape", max_row, false, warnings);
}
