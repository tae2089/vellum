//! In-cell rich-value images (`xl/metadata.xml` + `xl/richdata/*`) parser (#2533, #3875).

use std::collections::{BTreeMap, HashMap};

use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::parse_sheet_rels;
use crate::xlsx::types::XlsxSheetModel;
use crate::xlsx::zip::{ZipEntryMeta, ZipReadBudget, read_zip_entry_text};
use crate::xml_stream::find_attr;

const RICH_TYPE: &str = "XLRICHVALUE";
const RICH_PATH: &str = "xl/richdata";
const IN_CELL_IMAGE_WARNING: &str =
    "Some pictures placed in worksheet cells are not supported and are not displayed.";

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

fn xml_index(raw: Option<&str>) -> Option<usize> {
    let s = raw?.trim();
    if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse::<usize>().ok()
}

fn find_entry<'a>(entries: &'a [ZipEntryMeta], path: &str) -> Option<&'a ZipEntryMeta> {
    entries.iter().find(|e| e.name.eq_ignore_ascii_case(path))
}

fn read_opt(
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    path: &str,
    budget: &mut ZipReadBudget,
) -> String {
    find_entry(entries, path)
        .and_then(|e| read_zip_entry_text(bytes, e, budget).ok())
        .unwrap_or_default()
}

/// Catalog mapping 1-based cell `vm` index -> `Some(canonical_media_path)` or `None` (broken/web image).
pub type InCellImageCatalog = HashMap<usize, Option<String>>;

#[allow(clippy::too_many_lines)]
pub fn read_in_cell_image_catalog(
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    budget: &mut ZipReadBudget,
) -> InCellImageCatalog {
    let mut catalog = HashMap::new();
    let metadata = read_opt(bytes, entries, "xl/metadata.xml", budget);
    if metadata.is_empty() {
        return catalog;
    }
    let type_idx = find_tag_blocks(&metadata, "metadataType")
        .into_iter()
        .position(|b| find_attr(split_block(b).0, "name") == Some(RICH_TYPE));
    let Some(type_idx) = type_idx else {
        return catalog;
    };
    let future_body = find_tag_blocks(&metadata, "futureMetadata")
        .into_iter()
        .find(|b| find_attr(split_block(b).0, "name") == Some(RICH_TYPE))
        .map_or("", |b| split_block(b).1);
    let futures: Vec<Option<usize>> = find_tag_blocks(future_body, "bk")
        .into_iter()
        .map(|bk| {
            find_tag_blocks(split_block(bk).1, "rvb")
                .into_iter()
                .next()
                .and_then(|rvb| xml_index(find_attr(split_block(rvb).0, "i")))
        })
        .collect();
    let records_body = find_tag_blocks(&metadata, "valueMetadata")
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).1);
    let refs: Vec<Option<usize>> = find_tag_blocks(records_body, "bk")
        .into_iter()
        .map(|bk| {
            find_tag_blocks(split_block(bk).1, "rc")
                .into_iter()
                .find(|rc| xml_index(find_attr(split_block(rc).0, "t")) == Some(type_idx + 1))
                .and_then(|rc| xml_index(find_attr(split_block(rc).0, "v")))
                .and_then(|v| futures.get(v).copied().flatten())
        })
        .collect();
    if !refs.iter().any(Option::is_some) {
        return catalog;
    }

    let structures = read_opt(
        bytes,
        entries,
        "xl/richdata/rdrichvaluestructure.xml",
        budget,
    );
    let values = read_opt(bytes, entries, "xl/richdata/rdrichvalue.xml", budget);
    let rel_ids_xml = read_opt(bytes, entries, "xl/richdata/richvaluerel.xml", budget);
    let rels_xml = read_opt(
        bytes,
        entries,
        "xl/richdata/_rels/richvaluerel.xml.rels",
        budget,
    );
    let rich_rels = parse_sheet_rels(&rels_xml, RICH_PATH);
    let paths: Vec<Option<String>> = find_tag_blocks(&rel_ids_xml, "rel")
        .into_iter()
        .map(|blk| {
            let rid = find_attr(split_block(blk).0, "r:id")
                .or_else(|| find_attr(split_block(blk).0, "id"))?;
            let rel = rich_rels.get(rid)?;
            if rel.is_external || !rel.target.to_ascii_lowercase().starts_with("xl/media/") {
                return None;
            }
            find_entry(entries, &rel.target).map(|e| e.name.clone())
        })
        .collect();

    // None = not an image, Some(None) = web/broken image, Some(Some(field_idx)) = local image field
    let fields: Vec<Option<Option<usize>>> = find_tag_blocks(&structures, "s")
        .into_iter()
        .map(|blk| {
            let (attrs, body) = split_block(blk);
            let kind = find_attr(attrs, "t")?.to_ascii_lowercase();
            if kind == "_webimage" {
                return Some(None);
            }
            if kind != "_localimage" {
                return None;
            }
            let pos = find_tag_blocks(body, "k").into_iter().position(|k| {
                find_attr(split_block(k).0, "n") == Some("_rvRel:LocalImageIdentifier")
            });
            Some(pos)
        })
        .collect();

    // None = not an image, Some(None) = broken/unresolvable image, Some(Some(path)) = valid image
    let images: Vec<Option<Option<String>>> = find_tag_blocks(&values, "rv")
        .into_iter()
        .map(|blk| {
            let (attrs, body) = split_block(blk);
            let s_idx = xml_index(find_attr(attrs, "s"))?;
            let field_opt = fields.get(s_idx).copied().flatten()?;
            let Some(field) = field_opt else {
                return Some(None);
            };
            let v_blocks = find_tag_blocks(body, "v");
            let slot = v_blocks
                .get(field)
                .and_then(|vb| xml_index(Some(split_block(vb).1)));
            let resolved = slot.and_then(|i| paths.get(i).cloned().flatten());
            Some(resolved)
        })
        .collect();

    for (i, ref_opt) in refs.into_iter().enumerate() {
        if let Some(r) = ref_opt
            && let Some(Some(img)) = images.get(r)
        {
            catalog.insert(i + 1, img.clone());
        }
    }
    catalog
}

/// Applies resolved in-cell rich-value images onto error cells carrying `vm` attributes (#2533).
#[allow(clippy::implicit_hasher)]
pub fn apply_in_cell_images(
    sheet: &mut XlsxSheetModel,
    cell_vms: &[(u32, u32, usize)],
    catalog: &InCellImageCatalog,
    warnings: &mut Vec<String>,
) {
    if cell_vms.is_empty() || catalog.is_empty() {
        return;
    }
    let mut map: BTreeMap<String, BTreeMap<String, String>> = BTreeMap::new();
    for &(row, col, vm) in cell_vms {
        let Some(entry) = catalog.get(&vm) else {
            continue;
        };
        let key = format!("{row}:{col}");
        let Some(cell) = sheet.cells.get_mut(&key) else {
            continue;
        };
        if cell.raw_type != "e" {
            continue;
        }
        cell.value.clear();
        if let Some(path) = entry {
            map.entry(row.to_string())
                .or_default()
                .insert(col.to_string(), path.clone());
        } else if !warnings.iter().any(|w| w == IN_CELL_IMAGE_WARNING) {
            warnings.push(IN_CELL_IMAGE_WARNING.to_string());
        }
    }
    if !map.is_empty() {
        sheet.in_cell_images = Some(map);
    }
}
