//! Hands a drawing's chart part to the chart reader every Office format shares (#3874, #3875).

use std::collections::HashMap;

use serde_json::{Map, Value};

use crate::xlsx::drawing::find_entry;
use crate::xlsx::drawing_anchor::{find_tag_blocks, tags};
use crate::xlsx::links::{SheetRel, parse_sheet_rels};
use crate::xlsx::smartart::split_block;
use crate::xlsx::zip::{ZipEntryMeta, ZipReadBudget, read_zip_entry_text};
use crate::xml_stream::find_attr;

/// Puts a fragment back into its part's root element, whose attributes declare its prefixes.
pub(crate) fn within_root(part_xml: &str, fragment: &str) -> String {
    let root = tags(part_xml).find(|(_, tag)| !tag.closing);
    match root {
        Some((_, tag)) if !tag.self_closing => {
            format!("<{0}{1}>{fragment}</{0}>", tag.name, tag.attrs)
        }
        _ => fragment.to_string(),
    }
}

/// The relationships of a package part, by id.
pub(crate) fn read_part_rels(
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    part: &str,
    budget: &mut ZipReadBudget,
) -> HashMap<String, SheetRel> {
    let (dir, file) = part.rsplit_once('/').unwrap_or(("", part));
    let slash = if dir.is_empty() { "" } else { "/" };
    find_entry(entries, &format!("{dir}{slash}_rels/{file}.rels"))
        .and_then(|entry| read_zip_entry_text(bytes, entry, budget).ok())
        .map_or_default(|xml| parse_sheet_rels(&xml, dir))
}

/// The embedded media a part's relationships point to, by id.
pub(crate) fn media_paths<'a>(
    rels: impl Iterator<Item = (&'a String, &'a str)>,
    entries: &[ZipEntryMeta],
) -> Option<Value> {
    let paths: Map<String, Value> = rels
        .filter(|(_, path)| path.to_ascii_lowercase().starts_with("xl/media/"))
        .filter_map(|(id, path)| {
            find_entry(entries, path).map(|e| (id.clone(), Value::String(e.name.clone())))
        })
        .collect();
    (!paths.is_empty()).then_some(Value::Object(paths))
}

/// Adds the shapes drawn over a chart, with the pictures they use.
fn add_user_shapes(
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    chart: (&str, &str),
    out: &mut Map<String, Value>,
    budget: &mut ZipReadBudget,
) -> Option<()> {
    let (chart_path, chart_xml) = chart;
    if !chart_xml.contains("userShapes") {
        return None;
    }
    let shapes = find_tag_blocks(chart_xml, "userShapes")
        .into_iter()
        .next()?;
    let id = find_attr(split_block(shapes).0, "r:id")?;
    let rels = read_part_rels(bytes, entries, chart_path, budget);
    let rel = rels.get(id).filter(|rel| !rel.is_external)?;
    let entry = find_entry(entries, &rel.target)
        .filter(|entry| entry.name.to_ascii_lowercase().starts_with("xl/"))?;
    let xml = read_zip_entry_text(bytes, entry, budget).ok()?;
    if xml.contains("pic") {
        let rels = read_part_rels(bytes, entries, &entry.name, budget);
        let images = rels
            .iter()
            .filter(|(_, rel)| !rel.is_external && rel.rel_type.ends_with("/image"))
            .map(|(id, rel)| (id, rel.target.as_str()));
        if let Some(pictures) = media_paths(images, entries) {
            out.insert("drawingPictures".into(), pictures);
        }
    }
    out.insert("drawingXml".into(), Value::String(xml));
    Some(())
}

/// Reads a chart part; `None` when the package has no such part.
pub(crate) fn read_chart_part(
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    path: &str,
    budget: &mut ZipReadBudget,
) -> Option<Map<String, Value>> {
    let entry = find_entry(entries, path)?;
    let xml = read_zip_entry_text(bytes, entry, budget).ok()?;
    let mut out = Map::new();
    out.insert("chartPath".into(), Value::String(path.to_string()));
    let _ = add_user_shapes(bytes, entries, (&entry.name, &xml), &mut out, budget);
    out.insert("chartXml".into(), Value::String(xml));
    Some(out)
}
