//! Cached slideMaster and slideLayout loader for PPTX inheritance (#3883).

use std::collections::HashMap;

use crate::pptx::bullets::parse_lst_style;
use crate::pptx::shapes::{
    BoxPt, GroupTransform, MasterTxStyles, SlideWalkOut, collect_placeholder_boxes,
    parse_master_tx_styles, walk_shape_tree,
};
use crate::pptx::theme::{PptxThemeColors, parse_theme_xml, split_block};
use crate::pptx::theme_extra::{
    apply_master_clr_map, parse_slide_background_rich, with_clr_map_override,
};
use crate::pptx::types::{
    PptxConnector, PptxGradientFill, PptxParseError, PptxSlideElement, PptxTextBox,
};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::{SheetRel, parse_sheet_rels};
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

pub(crate) fn read_text_checked(
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    path: &str,
    budget: &mut ZipReadBudget,
) -> Result<Option<String>, PptxParseError> {
    let Some(entry) = find_entry(entries, path) else {
        return Ok(None);
    };
    read_zip_entry_text(bytes, entry, budget)
        .map(Some)
        .map_err(|e| PptxParseError::document_open_failed(e.message))
}

pub(crate) fn find_rel_target(
    rels: &HashMap<String, SheetRel>,
    type_suffix: &str,
    path_hint: &str,
) -> Option<String> {
    rels.values()
        .find(|r| !r.is_external && r.rel_type.ends_with(type_suffix))
        .or_else(|| {
            rels.values()
                .find(|r| !r.is_external && r.target.to_ascii_lowercase().contains(path_hint))
        })
        .map(|r| r.target.clone())
}

/// The theme a master links, or else `theme1.xml`, or else any numbered theme of the package.
pub(crate) fn theme_entry<'a>(
    entries: &'a [ZipEntryMeta],
    linked: Option<&str>,
) -> Option<&'a ZipEntryMeta> {
    let numbered = |entry: &&ZipEntryMeta| {
        entry
            .name
            .to_ascii_lowercase()
            .strip_prefix("ppt/theme/theme")
            .and_then(|rest| rest.strip_suffix(".xml"))
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
    };
    linked
        .and_then(|path| find_entry(entries, path))
        .or_else(|| find_entry(entries, "ppt/theme/theme1.xml"))
        .or_else(|| entries.iter().find(numbered))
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
    pub placeholders: HashMap<String, BoxPt>,
    pub placeholder_anchors: HashMap<String, String>,
    pub bg_color: Option<String>,
    pub bg_grad: Option<PptxGradientFill>,
    pub bg_image: Option<String>,
    pub xml: String,
    pub rels: HashMap<String, SheetRel>,
    pub has_slidenum_fld: bool,
    pub shape_count: usize,
    pub boxes: Vec<PptxTextBox>,
    pub connectors: Vec<PptxConnector>,
    pub elements: Vec<PptxSlideElement>,
}

#[derive(Default)]
pub(crate) struct CachedLayout {
    pub master_path: Option<String>,
    pub show_master: bool,
    pub theme_override: Option<PptxThemeColors>,
    pub placeholders: HashMap<String, BoxPt>,
    pub placeholder_anchors: HashMap<String, String>,
    pub bg_color: Option<String>,
    pub bg_grad: Option<PptxGradientFill>,
    pub bg_image: Option<String>,
    pub xml: String,
    pub rels: HashMap<String, SheetRel>,
    pub has_slidenum_fld: bool,
    pub shape_count: usize,
    pub boxes: Vec<PptxTextBox>,
    pub connectors: Vec<PptxConnector>,
    pub elements: Vec<PptxSlideElement>,
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn load_master(
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    path: &str,
    default_text_style_xml: &str,
    budget: &mut ZipReadBudget,
    shape_count: &mut usize,
    max_shapes: usize,
    extra_media: &mut Vec<String>,
) -> Result<CachedMaster, PptxParseError> {
    let Some(xml) = read_text_checked(bytes, entries, path, budget)? else {
        return Ok(CachedMaster {
            theme: PptxThemeColors::with_defaults(),
            ..Default::default()
        });
    };
    let (dir, rels_path) = part_rels_path(path);
    let rels = read_text_checked(bytes, entries, &rels_path, budget)?
        .map_or_default(|r| parse_sheet_rels(&r, &dir));
    let linked = find_rel_target(&rels, "/theme", "theme/");
    let mut theme = theme_entry(entries, linked.as_deref())
        .and_then(|entry| read_zip_entry_text(bytes, entry, budget).ok())
        .map_or_else(PptxThemeColors::with_defaults, |tx| parse_theme_xml(&tx));
    apply_master_clr_map(&mut theme, &xml);
    let mut tx_styles = parse_master_tx_styles(&xml, &theme, &rels);
    if !default_text_style_xml.is_empty() {
        tx_styles.default_levels = parse_lst_style(default_text_style_xml, &theme, &rels);
    }
    let placeholders = collect_placeholder_boxes(&xml);
    let placeholder_anchors = crate::pptx::shapes::collect_placeholder_anchors(&xml);
    let (bg_color, bg_grad, bg_image) = parse_slide_background_rich(&xml, &theme, &rels);
    if let Some(ref p) = bg_image {
        extra_media.push(p.to_ascii_lowercase());
    }
    let before = *shape_count;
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
            extra_media,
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
            1,
            shape_count,
            max_shapes,
            &mut out,
        )?;
    }
    let has_slidenum_fld = xml.to_ascii_lowercase().contains("slidenum");
    Ok(CachedMaster {
        theme,
        tx_styles,
        placeholders,
        placeholder_anchors,
        bg_color,
        bg_grad,
        bg_image,
        xml,
        rels,
        has_slidenum_fld,
        shape_count: shape_count.saturating_sub(before),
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
    default_text_style_xml: &str,
    budget: &mut ZipReadBudget,
    masters: &mut HashMap<String, CachedMaster>,
    shape_count: &mut usize,
    max_shapes: usize,
    extra_media: &mut Vec<String>,
) -> Result<CachedLayout, PptxParseError> {
    let Some(xml) = read_text_checked(bytes, entries, path, budget)? else {
        return Ok(CachedLayout {
            show_master: true,
            ..Default::default()
        });
    };
    let (dir, rels_path) = part_rels_path(path);
    let rels = read_text_checked(bytes, entries, &rels_path, budget)?
        .map_or_default(|r| parse_sheet_rels(&r, &dir));
    let master_path = find_rel_target(&rels, "/slideMaster", "slidemasters/");
    if let Some(mp) = master_path.as_deref()
        && !masters.contains_key(mp)
    {
        let m = load_master(
            bytes,
            entries,
            mp,
            default_text_style_xml,
            budget,
            shape_count,
            max_shapes,
            extra_media,
        )?;
        masters.insert(mp.to_string(), m);
    }
    let master = master_path.as_deref().and_then(|mp| masters.get(mp));
    let base_theme = master.map_or_else(PptxThemeColors::with_defaults, |m| m.theme.clone());
    let has_ovr = !find_tag_blocks(&xml, "clrMapOvr").is_empty();
    let theme = with_clr_map_override(&base_theme, &base_theme, &xml);
    let theme_override = has_ovr.then(|| theme.clone());
    let tx_styles = master.map_or_else(MasterTxStyles::default, |m| m.tx_styles.clone());
    let mut placeholders = master.map_or_else(HashMap::new, |m| m.placeholders.clone());
    placeholders.extend(collect_placeholder_boxes(&xml));
    let mut placeholder_anchors =
        master.map_or_else(HashMap::new, |m| m.placeholder_anchors.clone());
    placeholder_anchors.extend(crate::pptx::shapes::collect_placeholder_anchors(&xml));
    let (bg_color, bg_grad, bg_image) = parse_slide_background_rich(&xml, &theme, &rels);
    if let Some(ref p) = bg_image {
        extra_media.push(p.to_ascii_lowercase());
    }
    let before = *shape_count;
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
            extra_media,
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
            1,
            shape_count,
            max_shapes,
            &mut out,
        )?;
    }
    let has_slidenum_fld = xml.to_ascii_lowercase().contains("slidenum");
    Ok(CachedLayout {
        master_path,
        show_master: show_master_sp(&xml, "sldLayout"),
        theme_override,
        placeholders,
        placeholder_anchors,
        bg_color,
        bg_grad,
        bg_image,
        xml,
        rels,
        has_slidenum_fld,
        shape_count: shape_count.saturating_sub(before),
        boxes,
        connectors,
        elements,
    })
}
