//! Cacheless linear Basic Process SmartArt rebuild for XLSX drawings (#3745, #3875).

use std::collections::HashMap;

use serde_json::{Map, Value};

use crate::xlsx::drawing_anchor::{AnchorGeom, find_tag_blocks};
use crate::xlsx::drawing_shape::parse_shape_fields;
use crate::xlsx::smartart::{make_region, split_block};
use crate::xlsx::zip::ZipEntryMeta;
use crate::xml_stream::find_attr;

const MAX_PROCESS_STEPS: usize = 16;
const MAX_MODEL_POINTS: usize = 1024;

fn process_direction(layout_xml: &str) -> Option<&'static str> {
    let def = find_tag_blocks(layout_xml, "layoutDef")
        .into_iter()
        .next()?;
    let (attrs, body) = split_block(def);
    let uid = find_attr(attrs, "uniqueId")?.to_ascii_lowercase();
    if uid != "urn:microsoft.com/office/officeart/2005/8/layout/process1"
        && uid != "urn:microsoft.com/office/officeart/2005/8/layout/basicprocess"
    {
        return None;
    }
    let linear: Vec<&str> = find_tag_blocks(body, "alg")
        .into_iter()
        .filter(|b| find_attr(split_block(b).0, "type") == Some("lin"))
        .collect();
    if linear.len() != 1 {
        return None;
    }
    let dir = find_tag_blocks(split_block(linear[0]).1, "param")
        .into_iter()
        .find(|b| find_attr(split_block(b).0, "type") == Some("linDir"))
        .and_then(|b| find_attr(split_block(b).0, "val"))
        .unwrap_or("fromL");
    match dir {
        "fromL" => Some("fromL"),
        "fromR" => Some("fromR"),
        "fromT" => Some("fromT"),
        "fromB" => Some("fromB"),
        _ => None,
    }
}

#[allow(clippy::too_many_lines)]
pub(crate) fn rebuild_linear_process(
    data_xml: &str,
    layout_xml: &str,
    geom: &AnchorGeom,
    entries: &[ZipEntryMeta],
    theme_slots: &[String],
) -> Vec<(AnchorGeom, Value)> {
    let Some(dir) = process_direction(layout_xml) else {
        return Vec::new();
    };
    let pt_lst = find_tag_blocks(data_xml, "ptLst")
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).1);
    let points = find_tag_blocks(pt_lst, "pt");
    if points.is_empty() || points.len() > MAX_MODEL_POINTS {
        return Vec::new();
    }
    let mut roots = Vec::new();
    let mut nodes: HashMap<String, String> = HashMap::new();
    for pt in &points {
        let (attrs, body) = split_block(pt);
        let kind = find_attr(attrs, "type").unwrap_or("node");
        if kind == "doc" {
            if let Some(id) = find_attr(attrs, "modelId") {
                roots.push(id.to_string());
            }
            continue;
        }
        if matches!(kind, "pres" | "sibTrans" | "parTrans") {
            continue;
        }
        if kind != "node" {
            return Vec::new();
        }
        let Some(id) = find_attr(attrs, "modelId") else {
            return Vec::new();
        };
        if nodes.contains_key(id) || nodes.len() >= MAX_PROCESS_STEPS {
            return Vec::new();
        }
        let t_body = find_tag_blocks(body, "t")
            .into_iter()
            .next()
            .map_or("", |b| split_block(b).1);
        nodes.insert(id.to_string(), t_body.to_string());
    }
    if roots.len() != 1 || nodes.contains_key(&roots[0]) || nodes.is_empty() {
        return Vec::new();
    }
    let root = &roots[0];
    let cxn_lst = find_tag_blocks(data_xml, "cxnLst")
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).1);
    let mut children: HashMap<String, usize> = HashMap::new();
    for cxn in find_tag_blocks(cxn_lst, "cxn") {
        let (attrs, _) = split_block(cxn);
        if find_attr(attrs, "type").unwrap_or("parOf") != "parOf" {
            continue;
        }
        let Some(dest) = find_attr(attrs, "destId") else {
            return Vec::new();
        };
        if find_attr(attrs, "srcId") != Some(root.as_str())
            || !nodes.contains_key(dest)
            || children.contains_key(dest)
        {
            return Vec::new();
        }
        let ord = find_attr(attrs, "srcOrd")
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(children.len());
        children.insert(dest.to_string(), ord);
    }
    if children.len() != nodes.len() {
        return Vec::new();
    }
    let mut ordered: Vec<(String, usize)> = children.into_iter().collect();
    ordered.sort_by_key(|(_, ord)| *ord);

    let count = ordered.len();
    #[allow(clippy::cast_precision_loss)]
    let count_f = count as f64;
    let inset = 0.05;
    let gap = (0.32 / (count_f - 1.0).max(1.0)).min(0.085);
    let size = (1.0 - 2.0 * inset - (count_f - 1.0) * gap) / count_f;
    let fill = theme_slots
        .get(4)
        .cloned()
        .unwrap_or_else(|| "#bfdbfe".to_string());
    let stroke = theme_slots
        .get(5)
        .cloned()
        .unwrap_or_else(|| "#64748b".to_string());
    let arrow_prst = match dir {
        "fromR" => "leftArrow",
        "fromT" => "downArrow",
        "fromB" => "upArrow",
        _ => "rightArrow",
    };
    let place = |along: f64, extent: f64, cross: f64| -> Value {
        let start = if dir == "fromR" || dir == "fromB" {
            1.0 - along - extent
        } else {
            along
        };
        let margin = (1.0 - cross) / 2.0;
        if dir == "fromL" || dir == "fromR" {
            make_region(start, margin, extent, cross)
        } else {
            make_region(margin, start, cross, extent)
        }
    };

    let empty_rels = HashMap::new();
    let mut out = Vec::new();
    for (i, (id, _)) in ordered.into_iter().enumerate() {
        #[allow(clippy::cast_precision_loss)]
        let start = inset + (i as f64) * (size + gap);
        let body = nodes.get(&id).map_or("", String::as_str);
        let synth = format!("<xdr:sp><xdr:txBody>{body}</xdr:txBody></xdr:sp>");
        let mut fields = parse_shape_fields(&synth, &empty_rels, entries).unwrap_or_else(|| {
            let mut m = Map::new();
            m.insert("text".into(), Value::String(String::new()));
            m
        });
        geom.write_into(&mut fields);
        fields.insert("fill".into(), Value::String(fill.clone()));
        fields.insert("stroke".into(), Value::String(stroke.clone()));
        fields.insert("prstGeom".into(), Value::String("roundRect".into()));
        fields.insert("anchorRegion".into(), place(start, size, 0.57));
        out.push((geom.clone(), Value::Object(fields)));
        if i + 1 < count {
            let mut arrow = Map::new();
            geom.write_into(&mut arrow);
            arrow.insert("text".into(), Value::String(String::new()));
            arrow.insert("fill".into(), Value::String(stroke.clone()));
            arrow.insert("stroke".into(), Value::String(stroke.clone()));
            arrow.insert("prstGeom".into(), Value::String(arrow_prst.into()));
            arrow.insert(
                "anchorRegion".into(),
                place(start + size + gap * 0.17, gap * 0.66, 0.12),
            );
            out.push((geom.clone(), Value::Object(arrow)));
        }
    }
    out
}
