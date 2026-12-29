//! Cached slideMaster and slideLayout loader for PPTX inheritance (#3883).

use std::collections::HashMap;

use crate::pptx::shapes::{
    BoxPt, GroupTransform, MasterTxStyles, SlideWalkOut, collect_placeholder_boxes,
    parse_master_tx_styles, walk_shape_tree,
};
use crate::pptx::theme::{PptxThemeColors, parse_slide_background, parse_theme_xml, split_block};
use crate::pptx::types::{
    PptxConnector, PptxGradientFill, PptxParseError, PptxSlideElement, PptxTextBox,
};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::parse_sheet_rels;
use crate::xlsx::zip::{ZipEntryMeta, ZipReadBudget, read_zip_entry_text};
use crate::xml_stream::find_attr;

pub(crate) fn find_entry<'a>(entries: &'a [ZipEntryMeta], path: &str) -> Option<&'a ZipEntryMeta> {
    entries.iter().find(|e| e.name.eq_ignore_ascii_case(path))
}

pub(crate) fn part_rels_path(part_path: &str) -> (String, String) {
    match part_path.rsplit_once('/') {
        Some((dir, file)) => (dir.to_string(), format!("{dir}/_rels/{file}.rels")),
        None => (String::new(), format!("_rels/{part_path}.rels")),
    }
}

pub(crate) fn read_text_opt(
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    path: &str,
    budget: &mut ZipReadBudget,
) -> Option<String> {
    let entry = find_entry(entries, path)?;
    read_zip_entry_text(bytes, entry, budget).ok()
}

pub(crate) fn show_master_sp(xml: &str, tag: &str) -> bool {
    let Some(root) = find_tag_blocks(xml, tag).into_iter().next() else {
        return true;
    };
    !find_attr(split_block(root).0, "showMasterSp")
        .is_some_and(|v| v == "0" || v.eq_ignore_ascii_case("false"))
}

pub(crate) fn pick_slide_title(own: &[PptxTextBox], all: &[PptxTextBox], num: usize) -> String {
    let picked = own
        .iter()
        .find(|b| {
            b.is_title == Some(true) && b.paragraphs.iter().any(|p| !p.text.trim().is_empty())
        })
        .or_else(|| {
            own.iter()
                .find(|b| b.paragraphs.iter().any(|p| !p.text.trim().is_empty()))
        })
        .or_else(|| all.first());
    picked
        .and_then(|b| b.paragraphs.first())
        .map_or_else(|| format!("Slide {num}"), |p| p.text.clone())
}

#[derive(Default)]
pub(crate) struct CachedMaster {
    pub theme: PptxThemeColors,
    pub tx_styles: MasterTxStyles,
    pub bg_color: Option<String>,
    pub bg_grad: Option<PptxGradientFill>,
    pub boxes: Vec<PptxTextBox>,
    pub connectors: Vec<PptxConnector>,
    pub elements: Vec<PptxSlideElement>,
}

#[derive(Default)]
pub(crate) struct CachedLayout {
    pub master_path: Option<String>,
    pub show_master: bool,
    pub placeholders: HashMap<String, BoxPt>,
    pub bg_color: Option<String>,
    pub bg_grad: Option<PptxGradientFill>,
    pub boxes: Vec<PptxTextBox>,
    pub connectors: Vec<PptxConnector>,
    pub elements: Vec<PptxSlideElement>,
}

pub(crate) fn load_master(
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    path: &str,
    budget: &mut ZipReadBudget,
    shape_count: &mut usize,
    max_shapes: usize,
) -> Result<CachedMaster, PptxParseError> {
    let Some(xml) = read_text_opt(bytes, entries, path, budget) else {
        return Ok(CachedMaster {
            theme: PptxThemeColors::with_defaults(),
            ..Default::default()
        });
    };
    let (dir, rels_path) = part_rels_path(path);
    let rels = read_text_opt(bytes, entries, &rels_path, budget)
        .map_or_default(|r| parse_sheet_rels(&r, &dir));
    let theme_path = rels
        .values()
        .find(|r| !r.is_external && r.rel_type.ends_with("/theme"))
        .map(|r| r.target.clone());
    let theme = theme_path
        .as_deref()
        .and_then(|tp| read_text_opt(bytes, entries, tp, budget))
        .map_or_else(PptxThemeColors::with_defaults, |tx| parse_theme_xml(&tx));
    let tx_styles = parse_master_tx_styles(&xml, &theme);
    let (bg_color, bg_grad) = parse_slide_background(&xml, &theme);
    let mut boxes = Vec::new();
    let mut connectors = Vec::new();
    let mut elements = Vec::new();
    if let Some(tree) = find_tag_blocks(&xml, "spTree").into_iter().next() {
        let mut images = Vec::new();
        let mut tables = Vec::new();
        let mut charts = Vec::new();
        let mut out = SlideWalkOut {
            boxes: &mut boxes,
            connectors: &mut connectors,
            images: &mut images,
            tables: &mut tables,
            charts: &mut charts,
            elements: &mut elements,
            zip_bytes: bytes,
            zip_entries: entries,
            budget,
        };
        walk_shape_tree(
            split_block(tree).1,
            GroupTransform::default(),
            &theme,
            &HashMap::new(),
            &tx_styles,
            &rels,
            &HashMap::new(),
            true,
            shape_count,
            max_shapes,
            &mut out,
        )?;
    }
    Ok(CachedMaster {
        theme,
        tx_styles,
        bg_color,
        bg_grad,
        boxes,
        connectors,
        elements,
    })
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn load_layout(
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    path: &str,
    budget: &mut ZipReadBudget,
    masters: &mut HashMap<String, CachedMaster>,
    shape_count: &mut usize,
    max_shapes: usize,
) -> Result<CachedLayout, PptxParseError> {
    let Some(xml) = read_text_opt(bytes, entries, path, budget) else {
        return Ok(CachedLayout {
            show_master: true,
            ..Default::default()
        });
    };
    let (dir, rels_path) = part_rels_path(path);
    let rels = read_text_opt(bytes, entries, &rels_path, budget)
        .map_or_default(|r| parse_sheet_rels(&r, &dir));
    let master_path = rels
        .values()
        .find(|r| !r.is_external && r.rel_type.ends_with("/slideMaster"))
        .map(|r| r.target.clone());
    if let Some(mp) = master_path.as_deref()
        && !masters.contains_key(mp)
    {
        let m = load_master(bytes, entries, mp, budget, shape_count, max_shapes)?;
        masters.insert(mp.to_string(), m);
    }
    let theme = master_path
        .as_deref()
        .and_then(|mp| masters.get(mp))
        .map_or_else(PptxThemeColors::with_defaults, |m| m.theme.clone());
    let tx_styles = master_path
        .as_deref()
        .and_then(|mp| masters.get(mp))
        .map_or_else(MasterTxStyles::default, |m| m.tx_styles.clone());
    let placeholders = collect_placeholder_boxes(&xml);
    let (bg_color, bg_grad) = parse_slide_background(&xml, &theme);
    let mut boxes = Vec::new();
    let mut connectors = Vec::new();
    let mut elements = Vec::new();
    if let Some(tree) = find_tag_blocks(&xml, "spTree").into_iter().next() {
        let mut images = Vec::new();
        let mut tables = Vec::new();
        let mut charts = Vec::new();
        let mut out = SlideWalkOut {
            boxes: &mut boxes,
            connectors: &mut connectors,
            images: &mut images,
            tables: &mut tables,
            charts: &mut charts,
            elements: &mut elements,
            zip_bytes: bytes,
            zip_entries: entries,
            budget,
        };
        walk_shape_tree(
            split_block(tree).1,
            GroupTransform::default(),
            &theme,
            &placeholders,
            &tx_styles,
            &rels,
            &HashMap::new(),
            true,
            shape_count,
            max_shapes,
            &mut out,
        )?;
    }
    Ok(CachedLayout {
        master_path,
        show_master: show_master_sp(&xml, "sldLayout"),
        placeholders,
        bg_color,
        bg_grad,
        boxes,
        connectors,
        elements,
    })
}
