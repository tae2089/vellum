//! PPTX chart `<c:userShapes>` drawing XML and picture relationship loader (#3734).

use std::collections::BTreeMap;

use crate::pptx::ancestors::{find_entry, part_rels_path, read_text_opt};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::parse_sheet_rels;
use crate::xlsx::zip::{ZipEntryMeta, ZipReadBudget};
use crate::xml_stream::find_attr;

pub(crate) fn resolve_chart_user_shapes(
    chart_xml: &str,
    chart_path: &str,
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    budget: &mut ZipReadBudget,
    extra_media: &mut Vec<String>,
) -> (
    Option<String>,
    Option<BTreeMap<String, String>>,
    Option<bool>,
) {
    let Some(us_blk) = find_tag_blocks(chart_xml, "userShapes").into_iter().next() else {
        return (None, None, None);
    };
    let Some(rid) = find_attr(split_block(us_blk).0, "r:id") else {
        return (None, None, Some(true));
    };
    let (chart_dir, chart_rels_path) = part_rels_path(chart_path);
    let Some(chart_rels_xml) = read_text_opt(bytes, entries, &chart_rels_path, budget) else {
        return (None, None, Some(true));
    };
    let chart_rels = parse_sheet_rels(&chart_rels_xml, &chart_dir);
    let Some(d_rel) = chart_rels
        .get(rid)
        .filter(|r| !r.is_external && r.rel_type.ends_with("/chartUserShapes"))
    else {
        return (None, None, Some(true));
    };
    let Some(drawing_xml) = read_text_opt(bytes, entries, &d_rel.target, budget) else {
        return (None, None, Some(true));
    };
    let (d_dir, d_rels_path) = part_rels_path(&d_rel.target);
    let d_rels = read_text_opt(bytes, entries, &d_rels_path, budget)
        .map_or_default(|rx| parse_sheet_rels(&rx, &d_dir));
    let mut images = BTreeMap::new();
    let mut omitted = false;
    for pic in find_tag_blocks(&drawing_xml, "pic") {
        let Some(blip) = find_tag_blocks(split_block(pic).1, "blip")
            .into_iter()
            .next()
        else {
            continue;
        };
        let ba = split_block(blip).0;
        let Some(irid) = find_attr(ba, "r:embed").or_else(|| find_attr(ba, "embed")) else {
            continue;
        };
        if let Some(irel) = d_rels
            .get(irid)
            .filter(|r| !r.is_external && r.rel_type.ends_with("/image"))
            && find_entry(entries, &irel.target).is_some()
        {
            extra_media.push(irel.target.to_ascii_lowercase());
            images.insert(irid.to_string(), irel.target.clone());
        } else {
            omitted = true;
        }
    }
    if omitted {
        return (None, None, Some(true));
    }
    (
        Some(drawing_xml),
        (!images.is_empty()).then_some(images),
        None,
    )
}
