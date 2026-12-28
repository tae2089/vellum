//! Chart `c:userShapes` (chartDrawing XML) parser for XLSX charts (#3393, #3734, #3875).

use serde_json::{Map, Value};

use crate::xlsx::colors::normalize_argb;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::drawing_shape::json_f64;
use crate::xlsx::links::parse_sheet_rels;
use crate::xlsx::sheet_meta::is_truthy_attr;
use crate::xlsx::zip::{ZipEntryMeta, ZipReadBudget, read_zip_entry_text};
use crate::xml_stream::{decode_entities_bounded, find_attr};

fn split_block(block: &str) -> (&str, &str) {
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

fn find_entry<'a>(entries: &'a [ZipEntryMeta], path: &str) -> Option<&'a ZipEntryMeta> {
    entries.iter().find(|e| e.name.eq_ignore_ascii_case(path))
}

fn read_point(anchor: &str, tag: &str) -> (f64, f64) {
    let body = find_tag_blocks(anchor, tag)
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).1);
    let num = |k: &str| {
        find_tag_blocks(body, k)
            .into_iter()
            .next()
            .and_then(|b| split_block(b).1.trim().parse::<f64>().ok())
            .filter(|v| v.is_finite())
            .unwrap_or(0.0)
    };
    (num("x"), num("y"))
}

fn read_extra_color(xml: &str) -> Option<Value> {
    if let Some(srgb) = find_tag_blocks(xml, "srgbClr").into_iter().next()
        && let Some(c) = normalize_argb(find_attr(split_block(srgb).0, "val"))
    {
        let mut m = Map::new();
        m.insert("color".into(), Value::String(c));
        return Some(Value::Object(m));
    }
    if let Some(sc) = find_tag_blocks(xml, "schemeClr").into_iter().next() {
        let mut m = Map::new();
        m.insert("themeXml".into(), Value::String(sc.to_string()));
        return Some(Value::Object(m));
    }
    None
}

fn parse_shape_lines(sp_body: &str) -> Vec<Value> {
    let tx = find_tag_blocks(sp_body, "txBody")
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).1);
    let mut lines = Vec::new();
    let mut budget = 0usize;
    for p in find_tag_blocks(tx, "p") {
        let (_, pb) = split_block(p);
        let mut text = String::new();
        for t in find_tag_blocks(pb, "t") {
            let raw = split_block(t).1;
            let dec = decode_entities_bounded(raw, &mut budget).unwrap_or_else(|_| raw.to_string());
            text.push_str(&dec);
        }
        if text.is_empty() {
            continue;
        }
        let r_body = find_tag_blocks(pb, "r")
            .into_iter()
            .next()
            .map_or("", |b| split_block(b).1);
        let rpr = find_tag_blocks(r_body, "rPr")
            .into_iter()
            .next()
            .map(split_block);
        let size = rpr
            .and_then(|(a, _)| find_attr(a, "sz"))
            .and_then(|s| s.parse::<f64>().ok())
            .map(|v| v / 100.0)
            .filter(|v| v.is_finite() && *v > 0.0)
            .unwrap_or(11.0);
        let bold = rpr.is_some_and(|(a, _)| is_truthy_attr(find_attr(a, "b")));
        let color = rpr
            .and_then(|(_, b)| read_extra_color(b))
            .unwrap_or_else(|| {
                let mut m = Map::new();
                m.insert("color".into(), Value::String("#000000".into()));
                Value::Object(m)
            });
        let align = find_tag_blocks(pb, "pPr")
            .into_iter()
            .next()
            .and_then(|b| find_attr(split_block(b).0, "algn"))
            .unwrap_or("l");
        let mut ln = Map::new();
        ln.insert("text".into(), Value::String(text));
        ln.insert("size".into(), json_f64(size));
        ln.insert("color".into(), color);
        ln.insert("bold".into(), Value::Bool(bold));
        ln.insert("align".into(), Value::String(align.into()));
        lines.push(Value::Object(ln));
    }
    lines
}

fn parse_user_shape(
    body: &str,
    is_conn: bool,
    box_rect: (f64, f64, f64, f64),
    absolute: bool,
) -> Value {
    let sp_pr = find_tag_blocks(body, "spPr")
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).1);
    let prst = find_tag_blocks(sp_pr, "prstGeom")
        .into_iter()
        .next()
        .and_then(|b| find_attr(split_block(b).0, "prst"));
    let geometry = if is_conn || prst == Some("line") {
        "line"
    } else if matches!(prst, Some("ellipse" | "roundRect")) {
        prst.unwrap_or("rect")
    } else {
        "rect"
    };
    let ln_blk = find_tag_blocks(sp_pr, "ln")
        .into_iter()
        .next()
        .map(split_block);
    let line_width = ln_blk
        .and_then(|(a, _)| find_attr(a, "w"))
        .and_then(|s| s.parse::<f64>().ok())
        .map(|w| (w / 12_700.0).min(100.0))
        .filter(|v| v.is_finite())
        .unwrap_or(0.75);
    let line = ln_blk.and_then(|(_, b)| read_extra_color(b));
    let fill = if sp_pr.contains("noFill") {
        None
    } else {
        find_tag_blocks(sp_pr, "solidFill")
            .into_iter()
            .next()
            .and_then(|b| read_extra_color(split_block(b).1))
    };

    let mut m = Map::new();
    m.insert("x".into(), json_f64(box_rect.0));
    m.insert("y".into(), json_f64(box_rect.1));
    m.insert("width".into(), json_f64(box_rect.2));
    m.insert("height".into(), json_f64(box_rect.3));
    if absolute {
        m.insert("absolute".into(), Value::Bool(true));
    }
    m.insert("geometry".into(), Value::String(geometry.into()));
    if let Some(f) = fill {
        m.insert("fill".into(), f);
    }
    if let Some(l) = line {
        m.insert("line".into(), l);
    }
    m.insert("lineWidth".into(), json_f64(line_width));
    m.insert("lines".into(), Value::Array(parse_shape_lines(body)));
    Value::Object(m)
}

/// Resolves `<c:userShapes r:id="..."/>` for a chart and attaches `extras.userShapes` + updates `omittedFeatures`.
#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
pub fn attach_chart_user_shapes(
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    chart_path: &str,
    user_shapes_rid: &str,
    chart_obj: &mut Map<String, Value>,
    zip_budget: &mut ZipReadBudget,
) {
    let (c_dir, c_file) = match chart_path.rsplit_once('/') {
        Some((d, f)) => (d, f),
        None => ("", chart_path),
    };
    let c_rels_path = if c_dir.is_empty() {
        format!("_rels/{c_file}.rels")
    } else {
        format!("{c_dir}/_rels/{c_file}.rels")
    };
    let Some(c_rels_entry) = find_entry(entries, &c_rels_path) else {
        return;
    };
    let Ok(c_rels_xml) = read_zip_entry_text(bytes, c_rels_entry, zip_budget) else {
        return;
    };
    let c_rels = parse_sheet_rels(&c_rels_xml, c_dir);
    let Some(cd_rel) = c_rels.get(user_shapes_rid).filter(|r| !r.is_external) else {
        return;
    };
    let Some(cd_entry) = find_entry(entries, &cd_rel.target) else {
        return;
    };
    let Ok(cd_xml) = read_zip_entry_text(bytes, cd_entry, zip_budget) else {
        return;
    };

    let (d_dir, d_file) = match cd_entry.name.rsplit_once('/') {
        Some((d, f)) => (d, f),
        None => ("", cd_entry.name.as_str()),
    };
    let d_rels_path = if d_dir.is_empty() {
        format!("_rels/{d_file}.rels")
    } else {
        format!("{d_dir}/_rels/{d_file}.rels")
    };
    let d_rels = find_entry(entries, &d_rels_path)
        .and_then(|e| read_zip_entry_text(bytes, e, zip_budget).ok())
        .map_or_default(|xml| parse_sheet_rels(&xml, d_dir));

    let mut shapes: Vec<Value> = Vec::new();
    let mut incomplete = false;
    for (tag, is_abs) in [("relSizeAnchor", false), ("absSizeAnchor", true)] {
        for anchor in find_tag_blocks(&cd_xml, tag) {
            let (fx, fy) = read_point(anchor, "from");
            let (w, h) = if is_abs {
                let ext = find_tag_blocks(anchor, "ext")
                    .into_iter()
                    .next()
                    .map_or("", |b| split_block(b).0);
                let cx = find_attr(ext, "cx")
                    .and_then(|s| s.parse::<f64>().ok())
                    .unwrap_or(0.0)
                    / 12_700.0;
                let cy = find_attr(ext, "cy")
                    .and_then(|s| s.parse::<f64>().ok())
                    .unwrap_or(0.0)
                    / 12_700.0;
                (cx, cy)
            } else {
                let (tx, ty) = read_point(anchor, "to");
                (tx - fx, ty - fy)
            };
            if let Some(sp) = find_tag_blocks(anchor, "sp").into_iter().next() {
                shapes.push(parse_user_shape(
                    split_block(sp).1,
                    false,
                    (fx, fy, w, h),
                    is_abs,
                ));
            } else if let Some(cxn) = find_tag_blocks(anchor, "cxnSp").into_iter().next() {
                shapes.push(parse_user_shape(
                    split_block(cxn).1,
                    true,
                    (fx, fy, w, h),
                    is_abs,
                ));
            } else if let Some(pic) = find_tag_blocks(anchor, "pic").into_iter().next() {
                let blip_rid = find_tag_blocks(pic, "blip")
                    .into_iter()
                    .next()
                    .and_then(|b| {
                        let a = split_block(b).0;
                        find_attr(a, "r:embed").or_else(|| find_attr(a, "embed"))
                    });
                let resolved = blip_rid
                    .and_then(|rid| d_rels.get(rid))
                    .filter(|r| {
                        !r.is_external && r.target.to_ascii_lowercase().starts_with("xl/media/")
                    })
                    .and_then(|r| find_entry(entries, &r.target))
                    .map(|e| e.name.clone());
                if let (Some(rid), Some(path)) = (blip_rid, resolved) {
                    let mut rect = Map::new();
                    rect.insert("x".into(), json_f64(fx));
                    rect.insert("y".into(), json_f64(fy));
                    rect.insert("width".into(), json_f64(w));
                    rect.insert("height".into(), json_f64(h));
                    let mut pm = Map::new();
                    pm.insert("kind".into(), Value::String("picture".into()));
                    pm.insert("relId".into(), Value::String(rid.to_string()));
                    pm.insert("rect".into(), Value::Object(rect));
                    pm.insert("path".into(), Value::String(path));
                    if is_abs {
                        pm.insert("absolute".into(), Value::Bool(true));
                    }
                    shapes.push(Value::Object(pm));
                } else {
                    incomplete = true;
                }
            } else if !find_tag_blocks(anchor, "grpSp").is_empty()
                || !find_tag_blocks(anchor, "graphicFrame").is_empty()
            {
                incomplete = true;
            }
        }
    }

    if shapes.is_empty() {
        return;
    }
    let mut handled = Vec::new();
    if !incomplete {
        handled.push(Value::String("user shapes".into()));
        if let Some(omitted) = chart_obj
            .get_mut("omittedFeatures")
            .and_then(Value::as_array_mut)
        {
            omitted.retain(|v| v.as_str() != Some("user shapes"));
            if omitted.is_empty() {
                chart_obj.remove("omittedFeatures");
            }
        }
    }
    let mut extras = Map::new();
    extras.insert("handled".into(), Value::Array(handled));
    extras.insert("userShapes".into(), Value::Array(shapes));
    chart_obj.insert("extras".into(), Value::Object(extras));
}
