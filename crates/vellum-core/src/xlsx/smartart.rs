//! Saved SmartArt (`dgm:relIds` -> diagram drawing) and cacheless linear Basic Process rebuild (#3404, #3745, #3875).

use std::collections::HashMap;

use serde_json::{Map, Value};

use crate::xlsx::drawing_anchor::{AnchorGeom, find_tag_blocks};
use crate::xlsx::drawing_shape::{json_f64, parse_shape_fields};
use crate::xlsx::links::parse_sheet_rels;
use crate::xlsx::smartart_process::rebuild_linear_process;
use crate::xlsx::zip::{ZipEntryMeta, ZipReadBudget, read_zip_entry_text};
use crate::xml_stream::find_attr;

const MAX_SAVED_SHAPES: usize = 1024;

pub(crate) fn split_block(block: &str) -> (&str, &str) {
    let Some(gt) = block.find('>') else {
        return ("", "");
    };
    let head = &block[..gt];
    let attrs = head
        .find(|c: char| c.is_ascii_whitespace())
        .map_or("", |i| &head[i..]);
    let rest = &block[gt + 1..];
    let body = rest.rfind("</").map_or("", |end| &rest[..end]);
    (attrs, body)
}

fn local_entry<'a>(entries: &'a [ZipEntryMeta], path: Option<&str>) -> Option<&'a ZipEntryMeta> {
    let p = path?;
    if !p.to_ascii_lowercase().starts_with("xl/") {
        return None;
    }
    entries.iter().find(|e| e.name.eq_ignore_ascii_case(p))
}

fn read_rect(xfrm: &str, child: bool) -> Option<[f64; 4]> {
    let off_tag = if child { "chOff" } else { "off" };
    let ext_tag = if child { "chExt" } else { "ext" };
    let ext_attrs = find_tag_blocks(xfrm, ext_tag)
        .into_iter()
        .next()
        .map(|b| split_block(b).0)?;
    let off_attrs = find_tag_blocks(xfrm, off_tag)
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).0);
    let x = find_attr(off_attrs, "x")
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0);
    let y = find_attr(off_attrs, "y")
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0);
    let w = find_attr(ext_attrs, "cx")?.parse::<f64>().ok()?;
    let h = find_attr(ext_attrs, "cy")?.parse::<f64>().ok()?;
    (x.is_finite() && y.is_finite() && w.is_finite() && h.is_finite() && w > 0.0 && h > 0.0)
        .then_some([x, y, w, h])
}

pub(crate) fn make_region(x: f64, y: f64, width: f64, height: f64) -> Value {
    let mut region = Map::new();
    region.insert("x".into(), json_f64(x));
    region.insert("y".into(), json_f64(y));
    region.insert("w".into(), json_f64(width));
    region.insert("h".into(), json_f64(height));
    Value::Object(region)
}

fn saved_drawing_entry<'a>(
    bytes: &[u8],
    entries: &'a [ZipEntryMeta],
    data_entry: &ZipEntryMeta,
    data_xml: &str,
    parent_rels: &HashMap<String, String>,
    budget: &mut ZipReadBudget,
) -> Option<&'a ZipEntryMeta> {
    let ext_attrs = find_tag_blocks(data_xml, "dataModelExt")
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).0);
    let rel_id = find_attr(ext_attrs, "relId").or_else(|| find_attr(ext_attrs, "r:id"));
    let (dir, file) = match data_entry.name.rsplit_once('/') {
        Some((d, f)) => (d, f),
        None => ("", data_entry.name.as_str()),
    };
    let rel_path = if dir.is_empty() {
        format!("_rels/{file}.rels")
    } else {
        format!("{dir}/_rels/{file}.rels")
    };
    let rel_xml = local_entry(entries, Some(&rel_path))
        .and_then(|e| read_zip_entry_text(bytes, e, budget).ok())
        .unwrap_or_default();
    let local_rels = parse_sheet_rels(&rel_xml, dir);
    if let Some(id) = rel_id {
        let target = local_rels
            .get(id)
            .map(|r| r.target.as_str())
            .or_else(|| parent_rels.get(id).map(String::as_str));
        return local_entry(entries, target);
    }
    let diagram_links: Vec<&str> = local_rels
        .values()
        .filter(|r| !r.is_external && r.rel_type.ends_with("/diagramDrawing"))
        .map(|r| r.target.as_str())
        .collect();
    if diagram_links.len() == 1 {
        return local_entry(entries, Some(diagram_links[0]));
    }
    None
}

fn resolve_scheme_colors(xml: &str, theme_slots: &[String]) -> String {
    if !xml.contains("schemeClr") || theme_slots.is_empty() {
        return xml.to_string();
    }
    let mut out = xml.to_string();
    let pairs = [
        ("lt1", 0),
        ("bg1", 0),
        ("dk1", 1),
        ("tx1", 1),
        ("lt2", 2),
        ("bg2", 2),
        ("dk2", 3),
        ("tx2", 3),
        ("accent1", 4),
        ("accent2", 5),
        ("accent3", 6),
        ("accent4", 7),
        ("accent5", 8),
        ("accent6", 9),
    ];
    for (name, idx) in pairs {
        if let Some(hex) = theme_slots.get(idx).and_then(|s| s.strip_prefix('#')) {
            let pat1 = format!("<a:schemeClr val=\"{name}\"/>");
            let pat2 = format!("<a:schemeClr val='{name}'/>");
            let rep = format!("<a:srgbClr val=\"{hex}\"/>");
            out = out.replace(&pat1, &rep).replace(&pat2, &rep);
        }
    }
    out
}

fn parse_saved_shapes(
    xml: &str,
    geom: &AnchorGeom,
    entries: &[ZipEntryMeta],
    theme_slots: &[String],
) -> Vec<(AnchorGeom, Value)> {
    let Some(tree) = find_tag_blocks(xml, "spTree").into_iter().next() else {
        return Vec::new();
    };
    let (_, tree_body) = split_block(tree);
    let mut boxes: Vec<(&str, [f64; 4])> = Vec::new();
    for sp in find_tag_blocks(tree_body, "sp")
        .into_iter()
        .take(MAX_SAVED_SHAPES)
    {
        let (_, sp_body) = split_block(sp);
        let sp_pr = find_tag_blocks(sp_body, "spPr")
            .into_iter()
            .next()
            .map_or("", |b| split_block(b).1);
        let xfrm = find_tag_blocks(sp_pr, "xfrm")
            .into_iter()
            .next()
            .map_or("", |b| split_block(b).1);
        if let Some(rect) = read_rect(xfrm, false) {
            boxes.push((sp, rect));
        }
    }
    if boxes.is_empty() {
        return Vec::new();
    }
    let grp_pr = find_tag_blocks(tree_body, "grpSpPr")
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).1);
    let frame = read_rect(grp_pr, true).unwrap_or_else(|| {
        let mut min_x = 0.0_f64;
        let mut min_y = 0.0_f64;
        let mut max_x = f64::NEG_INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for (_, r) in &boxes {
            min_x = min_x.min(r[0]);
            min_y = min_y.min(r[1]);
            max_x = max_x.max(r[0] + r[2]);
            max_y = max_y.max(r[1] + r[3]);
        }
        [min_x, min_y, max_x - min_x, max_y - min_y]
    });
    if !(frame[2] > 0.0 && frame[3] > 0.0) {
        return Vec::new();
    }
    let empty_rels = HashMap::new();
    let mut out = Vec::new();
    for (sp_xml, r) in boxes {
        let resolved = resolve_scheme_colors(sp_xml, theme_slots);
        if let Some(mut fields) = parse_shape_fields(&resolved, &empty_rels, entries) {
            geom.write_into(&mut fields);
            fields.insert(
                "anchorRegion".into(),
                make_region(
                    (r[0] - frame[0]) / frame[2],
                    (r[1] - frame[1]) / frame[3],
                    r[2] / frame[2],
                    r[3] / frame[3],
                ),
            );
            out.push((geom.clone(), Value::Object(fields)));
        }
    }
    out
}

/// Attempts to parse saved SmartArt drawing boxes or rebuild a linear Basic Process SmartArt.
#[allow(clippy::implicit_hasher, clippy::too_many_arguments)]
pub fn read_saved_xlsx_smartart(
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    anchor_xml: &str,
    geom: &AnchorGeom,
    draw_rels: &HashMap<String, String>,
    theme_slots: &[String],
    budget: &mut ZipReadBudget,
) -> Vec<(AnchorGeom, Value)> {
    if !anchor_xml.contains("relIds") {
        return Vec::new();
    }
    let Some(rel_blk) = find_tag_blocks(anchor_xml, "relIds").into_iter().next() else {
        return Vec::new();
    };
    let (r_attrs, _) = split_block(rel_blk);
    let Some(dm_id) = find_attr(r_attrs, "r:dm").or_else(|| find_attr(r_attrs, "dm")) else {
        return Vec::new();
    };
    let Some(data_entry) = local_entry(entries, draw_rels.get(dm_id).map(String::as_str)) else {
        return Vec::new();
    };
    let Ok(data_xml) = read_zip_entry_text(bytes, data_entry, budget) else {
        return Vec::new();
    };
    if let Some(draw_entry) =
        saved_drawing_entry(bytes, entries, data_entry, &data_xml, draw_rels, budget)
        && let Ok(draw_xml) = read_zip_entry_text(bytes, draw_entry, budget)
    {
        let saved = parse_saved_shapes(&draw_xml, geom, entries, theme_slots);
        if !saved.is_empty() {
            return saved;
        }
    }
    if let Some(lo_id) = find_attr(r_attrs, "r:lo").or_else(|| find_attr(r_attrs, "lo"))
        && let Some(lo_entry) = local_entry(entries, draw_rels.get(lo_id).map(String::as_str))
        && let Ok(lo_xml) = read_zip_entry_text(bytes, lo_entry, budget)
    {
        return rebuild_linear_process(&data_xml, &lo_xml, geom, entries, theme_slots);
    }
    Vec::new()
}
