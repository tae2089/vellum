//! VML print header/footer picture parser (`<legacyDrawingHF>`) (#3399, #3552, #3759).

use std::collections::HashMap;

use serde_json::{Map, Value};

use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::drawing_shape::json_f64;
use crate::xlsx::links::{SheetRel, parse_sheet_rels};
use crate::xlsx::types::XlsxSheetModel;
use crate::xlsx::zip::{ZipEntryMeta, ZipReadBudget, read_zip_entry_text};
use crate::xml_stream::find_attr;

const HEADER_FOOTER_PICTURE_WARNING: &str =
    "Pictures in XLSX print headers and footers are not printed.";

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

fn valid_slot(id: &str) -> bool {
    let b = id.as_bytes();
    if b.len() < 2 || !matches!(b[0], b'L' | b'C' | b'R') || !matches!(b[1], b'H' | b'F') {
        return false;
    }
    matches!(&id[2..], "" | "EVEN" | "FIRST")
}

fn css_px(style: &str, side: &str) -> Option<f64> {
    for decl in style.split(';') {
        let Some((k, v)) = decl.split_once(':') else {
            continue;
        };
        if !k.trim().eq_ignore_ascii_case(side) {
            continue;
        }
        let val = v.trim().to_ascii_lowercase();
        let (num_s, mult) = if let Some(s) = val.strip_suffix("pt") {
            (s, 96.0 / 72.0)
        } else if let Some(s) = val.strip_suffix("px") {
            (s, 1.0)
        } else if let Some(s) = val.strip_suffix("in") {
            (s, 96.0)
        } else if let Some(s) = val.strip_suffix("cm") {
            (s, 96.0 / 2.54)
        } else if let Some(s) = val.strip_suffix("mm") {
            (s, 96.0 / 25.4)
        } else {
            continue;
        };
        if let Ok(n) = num_s.trim().parse::<f64>()
            && n.is_finite()
            && n > 0.0
        {
            return Some((n * mult).min(4096.0));
        }
    }
    None
}

fn crop_fraction(raw: Option<&str>) -> f64 {
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return 0.0;
    };
    let (num_s, div) = if let Some(x) = s.strip_suffix('f').or_else(|| s.strip_suffix('F')) {
        (x, 65_536.0)
    } else if let Some(x) = s.strip_suffix('%') {
        (x, 100.0)
    } else {
        (s, 1.0)
    };
    num_s
        .parse::<f64>()
        .ok()
        .filter(|v| v.is_finite())
        .map_or(0.0, |v| (v / div).clamp(-4.0, 4.0))
}

fn is_vml_on(raw: Option<&str>) -> bool {
    matches!(
        raw.map(str::trim).map(str::to_ascii_lowercase).as_deref(),
        Some("t" | "true" | "1")
    )
}

fn read_header_picture_style(attrs: &str) -> Option<Value> {
    let left = crop_fraction(find_attr(attrs, "cropleft"));
    let top = crop_fraction(find_attr(attrs, "croptop"));
    let right = crop_fraction(find_attr(attrs, "cropright"));
    let bottom = crop_fraction(find_attr(attrs, "cropbottom"));
    let has_crop = (left + right < 1.0)
        && (top + bottom < 1.0)
        && (left != 0.0 || top != 0.0 || right != 0.0 || bottom != 0.0);
    let gray = is_vml_on(find_attr(attrs, "grayscale"));
    let bilevel = is_vml_on(find_attr(attrs, "bilevel"));
    if !has_crop && !gray && !bilevel {
        return None;
    }
    let mut style = Map::new();
    if has_crop {
        let mut crop = Map::new();
        crop.insert("l".into(), json_f64(left));
        crop.insert("t".into(), json_f64(top));
        crop.insert("r".into(), json_f64(right));
        crop.insert("b".into(), json_f64(bottom));
        style.insert("crop".into(), Value::Object(crop));
    }
    if gray {
        style.insert("gray".into(), Value::Bool(true));
    }
    if bilevel {
        style.insert("bilevel".into(), Value::Bool(true));
    }
    Some(Value::Object(style))
}

fn find_entry<'a>(entries: &'a [ZipEntryMeta], path: &str) -> Option<&'a ZipEntryMeta> {
    entries.iter().find(|e| e.name.eq_ignore_ascii_case(path))
}

fn hf_needs_picture_slots(hf: &Map<String, Value>) -> Vec<String> {
    let mut needed = Vec::new();
    let pairs = [("odd", ""), ("even", "EVEN"), ("first", "FIRST")];
    for (key, suffix) in pairs {
        let Some(pair) = hf.get(key).and_then(Value::as_object) else {
            continue;
        };
        for (part, kind) in [("header", "H"), ("footer", "F")] {
            let Some(code) = pair.get(part).and_then(Value::as_str) else {
                continue;
            };
            let mut cur_sec = "C";
            let bytes = code.as_bytes();
            let mut i = 0usize;
            while i < bytes.len() {
                if bytes[i] == b'&' && i + 1 < bytes.len() {
                    let ch = (bytes[i + 1] as char).to_ascii_uppercase();
                    match ch {
                        'L' => cur_sec = "L",
                        'C' => cur_sec = "C",
                        'R' => cur_sec = "R",
                        'G' => {
                            let slot = format!("{cur_sec}{kind}{suffix}");
                            if !needed.contains(&slot) {
                                needed.push(slot);
                            }
                        }
                        _ => {}
                    }
                    i += 2;
                } else {
                    i += 1;
                }
            }
        }
    }
    needed
}

/// Attaches VML header/footer pictures onto `sheet.print_settings["headerFooter"]["pictures"]`
/// and emits the missing-header-picture warning when `&G` slots lack a resolved local image.
#[allow(clippy::implicit_hasher, clippy::too_many_arguments)]
pub fn apply_header_footer_pictures(
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    legacy_hf_rid: Option<&str>,
    sheet_rels: &HashMap<String, SheetRel>,
    sheet: &mut XlsxSheetModel,
    warnings: &mut Vec<String>,
    zip_budget: &mut ZipReadBudget,
) {
    let Some(hf_obj) = sheet
        .print_settings
        .get_mut("headerFooter")
        .and_then(Value::as_object_mut)
    else {
        return;
    };
    let needed = hf_needs_picture_slots(hf_obj);
    let mut pictures: Map<String, Value> = Map::new();

    if let Some(rid) = legacy_hf_rid
        && let Some(rel) = sheet_rels.get(rid)
        && !rel.is_external
        && rel.target.to_ascii_lowercase().starts_with("xl/")
        && let Some(vml_entry) = find_entry(entries, &rel.target)
    {
        let (vml_dir, vml_file) = match vml_entry.name.rsplit_once('/') {
            Some((d, f)) => (d, f),
            None => ("", vml_entry.name.as_str()),
        };
        let rels_path = if vml_dir.is_empty() {
            format!("_rels/{vml_file}.rels")
        } else {
            format!("{vml_dir}/_rels/{vml_file}.rels")
        };
        if let Some(re) = find_entry(entries, &rels_path)
            && let Ok(rels_xml) = read_zip_entry_text(bytes, re, zip_budget)
            && let Ok(vml_xml) = read_zip_entry_text(bytes, vml_entry, zip_budget)
        {
            let img_rels = parse_sheet_rels(&rels_xml, vml_dir);
            for shape in find_tag_blocks(&vml_xml, "shape") {
                let (s_attrs, s_body) = split_block(shape);
                let Some(slot) = find_attr(s_attrs, "id")
                    .map(|s| s.trim().to_ascii_uppercase())
                    .filter(|s| valid_slot(s))
                else {
                    continue;
                };
                if pictures.contains_key(&slot) {
                    continue;
                }
                let Some(img_blk) = find_tag_blocks(s_body, "imagedata").into_iter().next() else {
                    continue;
                };
                let (i_attrs, _) = split_block(img_blk);
                let Some(i_rid) = find_attr(i_attrs, "o:relid")
                    .or_else(|| find_attr(i_attrs, "r:id"))
                    .or_else(|| find_attr(i_attrs, "relid"))
                else {
                    continue;
                };
                let Some(target) = img_rels.get(i_rid).filter(|r| !r.is_external) else {
                    continue;
                };
                if !target.target.to_ascii_lowercase().starts_with("xl/media/") {
                    continue;
                }
                let Some(media_entry) = find_entry(entries, &target.target) else {
                    continue;
                };
                let style_attr = find_attr(s_attrs, "style").unwrap_or("");
                let mut pic = Map::new();
                pic.insert("path".into(), Value::String(media_entry.name.clone()));
                if let Some(w) = css_px(style_attr, "width") {
                    pic.insert("width".into(), json_f64(w));
                }
                if let Some(h) = css_px(style_attr, "height") {
                    pic.insert("height".into(), json_f64(h));
                }
                if let Some(st) = read_header_picture_style(i_attrs) {
                    pic.insert("style".into(), st);
                }
                pictures.insert(slot, Value::Object(pic));
            }
        }
    }

    let missing_any = needed.iter().any(|slot| !pictures.contains_key(slot));
    if !pictures.is_empty() {
        hf_obj.insert("pictures".into(), Value::Object(pictures));
    }
    if missing_any && !warnings.iter().any(|w| w == HEADER_FOOTER_PICTURE_WARNING) {
        warnings.push(HEADER_FOOTER_PICTURE_WARNING.to_string());
    }
}
