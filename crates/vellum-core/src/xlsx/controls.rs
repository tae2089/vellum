//! Worksheet form controls (`<controls>` + VML `<legacyDrawing>`) parser (#3875).

use std::collections::HashMap;

use serde_json::{Map, Value};

use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xlsx::types::XlsxSheetModel;
use crate::xlsx::zip::{ZipEntryMeta, ZipReadBudget, read_zip_entry_text};
use crate::xml_stream::{decode_entities_bounded, find_attr};

struct CtrlProp {
    kind: String,
    checked: bool,
    mixed: bool,
    name: String,
    v_align: Option<String>,
}

fn to_control_v_align(raw: Option<&str>) -> Option<&'static str> {
    match raw?.trim().to_ascii_lowercase().as_str() {
        "center" | "distributed" => Some("center"),
        "bottom" => Some("bottom"),
        _ => None,
    }
}

fn split_tag_block(block: &str) -> (&str, &str) {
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

fn first_block<'a>(xml: &'a str, a: &str, b: &str) -> Option<(&'a str, &'a str)> {
    find_tag_blocks(xml, a)
        .into_iter()
        .next()
        .or_else(|| find_tag_blocks(xml, b).into_iter().next())
        .map(split_tag_block)
}

fn is_vml_hidden(attrs: &str) -> bool {
    let Some(style) = find_attr(attrs, "style") else {
        return false;
    };
    let mut vis = "";
    for decl in style.split(';') {
        if let Some((k, v)) = decl.split_once(':')
            && k.trim().eq_ignore_ascii_case("visibility")
        {
            vis = v.trim();
        }
    }
    vis.eq_ignore_ascii_case("hidden")
}

fn extract_textbox(body: &str) -> String {
    let Some((_, tb)) = first_block(body, "v:textbox", "textbox") else {
        return String::new();
    };
    let mut plain = String::new();
    let mut in_tag = false;
    for ch in tb.chars() {
        if ch == '<' {
            in_tag = true;
        } else if ch == '>' {
            in_tag = false;
        } else if !in_tag {
            plain.push(ch);
        }
    }
    let mut budget = 0usize;
    let dec = decode_entities_bounded(&plain, &mut budget).unwrap_or(plain);
    dec.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn parse_vml_anchor(text: &str) -> Option<[u32; 8]> {
    let nums: Vec<i64> = text
        .split(',')
        .filter_map(|p| p.trim().parse::<i64>().ok())
        .collect();
    if nums.len() < 7 {
        return None;
    }
    let clamp = |i: usize| u32::try_from(nums.get(i).copied().unwrap_or(0).max(0)).unwrap_or(0);
    let from_col = clamp(0);
    let from_row = clamp(2);
    let to_col = clamp(4).max(from_col);
    let to_row = clamp(6).max(from_row);
    Some([
        from_col,
        clamp(1),
        from_row,
        clamp(3),
        to_col,
        clamp(5),
        to_row,
        clamp(7),
    ])
}

#[allow(clippy::too_many_arguments)]
fn build_control_json(
    kind: &str,
    label: &str,
    checked: bool,
    mixed: bool,
    anchor: [u32; 8],
    v_align: Option<&str>,
) -> Value {
    let mut m = Map::new();
    m.insert("kind".into(), Value::String(kind.into()));
    m.insert("label".into(), Value::String(label.into()));
    m.insert("checked".into(), Value::Bool(checked));
    if mixed {
        m.insert("mixed".into(), Value::Bool(true));
    }
    m.insert("fromCol".into(), Value::Number(anchor[0].into()));
    m.insert("fromColOffPx".into(), Value::Number(anchor[1].into()));
    m.insert("fromRow".into(), Value::Number(anchor[2].into()));
    m.insert("fromRowOffPx".into(), Value::Number(anchor[3].into()));
    m.insert("toCol".into(), Value::Number(anchor[4].into()));
    m.insert("toColOffPx".into(), Value::Number(anchor[5].into()));
    m.insert("toRow".into(), Value::Number(anchor[6].into()));
    m.insert("toRowOffPx".into(), Value::Number(anchor[7].into()));
    if let Some(va) = v_align {
        m.insert("vAlign".into(), Value::String(va.into()));
    }
    Value::Object(m)
}

fn parse_vml_controls(
    vml_xml: &str,
    props: &[CtrlProp],
    sheet_name: &str,
    warnings: &mut Vec<String>,
) -> Vec<(u32, u32, Value)> {
    let mut out = Vec::new();
    let mut prop_idx = 0usize;
    for sh in find_tag_blocks(vml_xml, "shape") {
        let (sh_attrs, sh_body) = split_tag_block(sh);
        let Some((cd_attrs, cd_body)) = first_block(sh_body, "x:ClientData", "ClientData") else {
            continue;
        };
        let obj_type = find_attr(cd_attrs, "ObjectType")
            .unwrap_or("")
            .to_ascii_lowercase();
        if obj_type == "note" {
            continue;
        }
        let idx = prop_idx;
        prop_idx += 1;
        if is_vml_hidden(sh_attrs) {
            continue;
        }
        if obj_type != "checkbox" && obj_type != "radio" {
            let label = if obj_type.is_empty() {
                "unknown"
            } else {
                &obj_type
            };
            warnings.push(format!(
                "Sheet \"{sheet_name}\": unsupported form control \"{label}\"."
            ));
            continue;
        }
        let idx_u32 = u32::try_from(idx).unwrap_or(0);
        let anchor = first_block(cd_body, "x:Anchor", "Anchor")
            .and_then(|(_, body)| parse_vml_anchor(body))
            .unwrap_or([0, 0, idx_u32, 0, 2, 0, idx_u32, 0]);
        let matched = props.get(idx);
        let tb = extract_textbox(sh_body);
        let label = if tb.is_empty() {
            matched.map_or("", |m| m.name.as_str())
        } else {
            &tb
        };
        let (checked, mixed) = if let Some(m) = matched {
            (m.checked, m.mixed)
        } else if let Some((_, chk)) = first_block(cd_body, "x:Checked", "Checked") {
            let v = chk.trim();
            if v == "2" {
                (false, true)
            } else {
                (v != "0", false)
            }
        } else {
            (false, false)
        };
        let vml_valign = first_block(cd_body, "x:TextVAlign", "TextVAlign").map(|(_, b)| b);
        let va = to_control_v_align(matched.and_then(|m| m.v_align.as_deref()).or(vml_valign));
        let kind = if obj_type == "radio" {
            "radio"
        } else {
            "checkbox"
        };
        out.push((
            anchor[6],
            anchor[4],
            build_control_json(kind, label, checked, mixed, anchor, va),
        ));
    }
    out
}

/// Parses sheet `<controls>` and `<legacyDrawing>` VML into `sheet.controls` (#1712, #2636).
#[allow(clippy::implicit_hasher, clippy::too_many_arguments)]
pub fn apply_sheet_controls(
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    control_refs: &[(String, String)],
    legacy_drawing_rid: Option<&str>,
    sheet_rels: &HashMap<String, SheetRel>,
    sheet: &mut XlsxSheetModel,
    warnings: &mut Vec<String>,
    zip_budget: &mut ZipReadBudget,
) {
    if control_refs.is_empty() && legacy_drawing_rid.is_none() {
        return;
    }
    let mut props = Vec::new();
    for (name, rid) in control_refs {
        if let Some(rel) = sheet_rels.get(rid)
            && !rel.is_external
            && let Some(entry) = entries
                .iter()
                .find(|e| e.name.eq_ignore_ascii_case(&rel.target))
            && let Ok(xml) = read_zip_entry_text(bytes, entry, zip_budget)
        {
            let fp = find_tag_blocks(&xml, "formControlPr").into_iter().next();
            let attrs = fp.map_or("", |b| split_tag_block(b).0);
            let kind = find_attr(attrs, "objectType")
                .unwrap_or("CheckBox")
                .to_string();
            let chk = find_attr(attrs, "checked").map(str::to_ascii_lowercase);
            props.push(CtrlProp {
                kind,
                checked: chk.as_deref() == Some("checked"),
                mixed: chk.as_deref() == Some("mixed"),
                name: name.clone(),
                v_align: find_attr(attrs, "textVAlign").map(str::to_string),
            });
        }
    }
    let vml_xml = legacy_drawing_rid
        .and_then(|rid| sheet_rels.get(rid))
        .filter(|r| !r.is_external)
        .and_then(|r| {
            entries
                .iter()
                .find(|e| e.name.eq_ignore_ascii_case(&r.target))
        })
        .and_then(|e| read_zip_entry_text(bytes, e, zip_budget).ok());

    let parsed: Vec<(u32, u32, Value)> = if let Some(vml) = vml_xml {
        parse_vml_controls(&vml, &props, &sheet.name, warnings)
    } else {
        props
            .iter()
            .filter(|p| {
                p.kind.eq_ignore_ascii_case("checkbox") || p.kind.eq_ignore_ascii_case("radio")
            })
            .enumerate()
            .map(|(i, p)| {
                let row = u32::try_from(i).unwrap_or(0);
                let kind = if p.kind.eq_ignore_ascii_case("radio") {
                    "radio"
                } else {
                    "checkbox"
                };
                let mut m = Map::new();
                m.insert("kind".into(), Value::String(kind.into()));
                m.insert("label".into(), Value::String(p.name.clone()));
                m.insert("checked".into(), Value::Bool(p.checked));
                if p.mixed {
                    m.insert("mixed".into(), Value::Bool(true));
                }
                if let Some(va) = to_control_v_align(p.v_align.as_deref()) {
                    m.insert("vAlign".into(), Value::String(va.into()));
                }
                m.insert("fromCol".into(), Value::Number(0.into()));
                m.insert("fromRow".into(), Value::Number(row.into()));
                m.insert("toCol".into(), Value::Number(2.into()));
                m.insert("toRow".into(), Value::Number(row.into()));
                (row, 2, Value::Object(m))
            })
            .collect()
    };

    if parsed.is_empty() {
        return;
    }
    let mut vals = Vec::with_capacity(parsed.len());
    for (to_row, to_col, v) in parsed {
        sheet.rows = sheet.rows.max(to_row + 1);
        sheet.cols = sheet.cols.max(to_col + 1);
        vals.push(v);
    }
    sheet.controls = Some(vals);
}
