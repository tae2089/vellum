//! Worksheet drawing parser (`xl/drawings/drawing*.xml`): images, shapes, charts (#3874).

use std::collections::HashMap;

use serde_json::{Map, Value};

use crate::xlsx::chart::parse_ooxml_chart_xml;
use crate::xlsx::chart_user_shapes::attach_chart_user_shapes;
use crate::xlsx::drawing_anchor::{
    AnchorGeom, compute_max_anchor_row, find_tag_blocks, keep_anchor_for_sheet, parse_anchor_geom,
};
use crate::xlsx::drawing_shape::{parse_picture_style, parse_shape_fields};
use crate::xlsx::links::parse_sheet_rels;
use crate::xlsx::sheet_meta::is_truthy_attr;
use crate::xlsx::smartart::read_saved_xlsx_smartart;
use crate::xlsx::types::XlsxSheetModel;
use crate::xlsx::zip::{ZipEntryMeta, ZipReadBudget, read_zip_entry_text};
use crate::xlsx_stream::{XLSX_MAX_COLS, XLSX_MAX_ROWS};
use crate::xml_stream::{XmlStreamTokenizer, XmlToken, find_attr, local_name};

fn is_drawing_hidden(xml: &str) -> bool {
    if !xml.contains("hidden") {
        return false;
    }
    let Ok(mut tok) = XmlStreamTokenizer::new(xml) else {
        return false;
    };
    while let Ok(Some(token)) = tok.next_token() {
        if let XmlToken::StartElement {
            name,
            attrs_raw: attrs,
            ..
        } = token
            && local_name(name) == "cNvPr"
        {
            return is_truthy_attr(find_attr(attrs, "hidden"));
        }
    }
    false
}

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

fn find_entry<'a>(entries: &'a [ZipEntryMeta], path: &str) -> Option<&'a ZipEntryMeta> {
    entries.iter().find(|e| e.name.eq_ignore_ascii_case(path))
}

#[allow(clippy::too_many_arguments)]
fn parse_chart_anchor(
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    geom: &AnchorGeom,
    chart_rid: Option<String>,
    draw_rels: &HashMap<String, String>,
    theme_slots: &[String],
    warnings: &mut Vec<String>,
    zip_budget: &mut ZipReadBudget,
) -> (AnchorGeom, Value) {
    let mut cg = geom.clone();
    if cg.to_col_off_px.is_none() {
        cg.to_col = cg
            .to_col
            .max(cg.from_col + 2)
            .min(i64::from(XLSX_MAX_COLS - 1));
    }
    if cg.to_row_off_px.is_none() {
        cg.to_row = cg
            .to_row
            .max(cg.from_row + 4)
            .min(i64::from(XLSX_MAX_ROWS - 1));
    }
    let mut obj = Map::new();
    cg.write_into(&mut obj);
    if let Some(rid) = chart_rid {
        if let Some(cpath) = draw_rels.get(&rid)
            && let Some(centry) = find_entry(entries, cpath)
            && let Ok(cxml) = read_zip_entry_text(bytes, centry, zip_budget)
        {
            let mut parsed = parse_ooxml_chart_xml(&cxml, theme_slots);
            if let Some(chart_obj) = parsed.as_object_mut()
                && let Some(rid_val) = chart_obj.remove("_userShapesRid")
                && let Some(us_rid) = rid_val.as_str()
            {
                attach_chart_user_shapes(
                    bytes,
                    entries,
                    &centry.name,
                    us_rid,
                    chart_obj,
                    zip_budget,
                );
            }
            let has_vals = parsed
                .get("series")
                .and_then(Value::as_array)
                .is_some_and(|arr| {
                    arr.iter().any(|s| {
                        s.get("values")
                            .and_then(Value::as_array)
                            .is_some_and(|v| !v.is_empty())
                    })
                });
            if has_vals {
                obj.insert("chart".into(), parsed);
            } else {
                let reason = parsed
                    .get("warnings")
                    .and_then(Value::as_array)
                    .and_then(|w| w.first())
                    .and_then(Value::as_str);
                let title = parsed
                    .get("title")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("Chart unavailable");
                obj.insert("chart".into(), Value::Null);
                obj.insert("fallbackLabel".into(), Value::String(title.to_string()));
                if let Some(r) = reason {
                    warnings.push(format!("Chart skipped ({cpath}): {r}"));
                } else {
                    warnings.push(format!("Unsupported or empty chart: {cpath}"));
                }
            }
        } else {
            obj.insert("chart".into(), Value::Null);
            obj.insert(
                "fallbackLabel".into(),
                Value::String("Chart unavailable".into()),
            );
            warnings.push(format!(
                "Embedded chart missing: {}",
                draw_rels.get(&rid).map_or(rid.as_str(), String::as_str)
            ));
        }
    } else {
        obj.insert("chart".into(), Value::Null);
        obj.insert(
            "fallbackLabel".into(),
            Value::String("Unsupported SmartArt".into()),
        );
        let msg =
            "SmartArt diagrams are not supported and are shown as placeholders in this workbook.";
        if !warnings.iter().any(|w| w == msg) {
            warnings.push(msg.into());
        }
    }
    (cg, Value::Object(obj))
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
    let (draw_dir, draw_file) = match drawing_path.rsplit_once('/') {
        Some((d, f)) => (d, f),
        None => ("", drawing_path),
    };
    let rels_path = if draw_dir.is_empty() {
        format!("_rels/{draw_file}.rels")
    } else {
        format!("{draw_dir}/_rels/{draw_file}.rels")
    };
    let draw_rels: HashMap<String, String> = match find_entry(entries, &rels_path)
        .and_then(|re| read_zip_entry_text(bytes, re, zip_budget).ok())
    {
        Some(rxml) => parse_sheet_rels(&rxml, draw_dir)
            .into_iter()
            .map(|(k, v)| (k, v.target))
            .collect(),
        None => HashMap::new(),
    };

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
        let geom = parse_anchor_geom(anchor_xml, is_abs);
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
                charts.push(parse_chart_anchor(
                    bytes,
                    entries,
                    &geom,
                    None,
                    &draw_rels,
                    theme_slots,
                    warnings,
                    zip_budget,
                ));
            } else {
                shapes.extend(smart_shapes);
            }
        } else if chart_rid.is_some() {
            charts.push(parse_chart_anchor(
                bytes,
                entries,
                &geom,
                chart_rid,
                &draw_rels,
                theme_slots,
                warnings,
                zip_budget,
            ));
        }
        for pic_xml in find_tag_blocks(anchor_xml, "pic") {
            if is_drawing_hidden(pic_xml) {
                continue;
            }
            let Some(rid) = find_blip_embed_rid(pic_xml) else {
                warnings.push("Embedded worksheet image is missing relationship ID.".into());
                continue;
            };
            let Some(mpath) = draw_rels.get(&rid) else {
                warnings.push(format!("Embedded worksheet image missing: {rid}"));
                continue;
            };
            if find_entry(entries, mpath).is_none() {
                warnings.push(format!("Embedded worksheet image missing: {mpath}"));
                continue;
            }
            let mut obj = Map::new();
            geom.write_into(&mut obj);
            obj.insert("mediaPath".into(), Value::String(mpath.clone()));
            obj.insert("style".into(), parse_picture_style(pic_xml, &draw_rels));
            images.push((geom.clone(), Value::Object(obj)));
        }
        for sp_xml in find_tag_blocks(anchor_xml, "sp") {
            if is_drawing_hidden(sp_xml) {
                continue;
            }
            if let Some(mut fields) = parse_shape_fields(sp_xml, &draw_rels, entries) {
                geom.write_into(&mut fields);
                shapes.push((geom.clone(), Value::Object(fields)));
            }
        }
        if !find_tag_blocks(anchor_xml, "cxnSp").is_empty() {
            let msg = "Sheet contains an unsupported connector drawing object.";
            if !warnings.iter().any(|w| w == msg) {
                warnings.push(msg.into());
            }
        }
    }

    let expand_charts = sheet.chart_sheet != Some(true);
    sheet.charts = filter_and_expand(charts, sheet, "chart", max_row, expand_charts, warnings);
    sheet.images = filter_and_expand(images, sheet, "image", max_row, true, warnings);
    sheet.shapes = filter_and_expand(shapes, sheet, "shape", max_row, true, warnings);
}
