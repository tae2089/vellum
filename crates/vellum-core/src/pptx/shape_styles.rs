//! PPTX master `txStyles` and placeholder anchors.

use std::collections::HashMap;

use crate::pptx::bullets::{PptxLevelStyle, parse_lst_style};
use crate::pptx::text::parse_body_props;
use crate::pptx::theme::{PptxThemeColors, resolve_drawing_color, split_block};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::find_attr;

#[derive(Debug, Clone)]
pub struct TxStyleDef {
    pub font_size: f64,
    pub bold: bool,
    pub color: String,
}

#[derive(Debug, Clone)]
pub struct MasterTxStyles {
    pub title: TxStyleDef,
    pub body: TxStyleDef,
    pub other: TxStyleDef,
    pub(crate) default_levels: HashMap<i8, PptxLevelStyle>,
    pub(crate) title_levels: HashMap<i8, PptxLevelStyle>,
    pub(crate) body_levels: HashMap<i8, PptxLevelStyle>,
    pub(crate) other_levels: HashMap<i8, PptxLevelStyle>,
    pub(crate) placeholders: crate::pptx::text::placeholders::PlaceholderStyles,
}

impl Default for MasterTxStyles {
    fn default() -> Self {
        let base = TxStyleDef {
            font_size: 16.0,
            bold: false,
            color: "#0f172a".to_string(),
        };
        Self {
            title: TxStyleDef {
                font_size: 32.0,
                bold: true,
                color: "#0f172a".to_string(),
            },
            body: base.clone(),
            other: base,
            default_levels: HashMap::new(),
            title_levels: HashMap::new(),
            body_levels: HashMap::new(),
            other_levels: HashMap::new(),
            placeholders: crate::pptx::text::placeholders::PlaceholderStyles::default(),
        }
    }
}

fn parse_tx_style_def(
    body: &str,
    tag: &str,
    theme: &PptxThemeColors,
    fallback: TxStyleDef,
) -> TxStyleDef {
    let Some(blk) = find_tag_blocks(body, tag).into_iter().next() else {
        return fallback;
    };
    let Some(lvl1) = find_tag_blocks(split_block(blk).1, "lvl1pPr")
        .into_iter()
        .next()
    else {
        return fallback;
    };
    let Some(def_rpr) = find_tag_blocks(split_block(lvl1).1, "defRPr")
        .into_iter()
        .next()
    else {
        return fallback;
    };
    let (attrs, db) = split_block(def_rpr);
    let font_size = find_attr(attrs, "sz")
        .and_then(|s| s.parse::<f64>().ok())
        .map_or(fallback.font_size, |sz| sz / 100.0);
    let bold = find_attr(attrs, "b").map_or(fallback.bold, |b| b == "1" || b == "true");
    let color = resolve_drawing_color(db, theme).unwrap_or(fallback.color);
    TxStyleDef {
        font_size,
        bold,
        color,
    }
}

#[must_use]
#[allow(clippy::implicit_hasher)]
pub fn parse_master_tx_styles(
    master_xml: &str,
    theme: &PptxThemeColors,
    rels: &HashMap<String, SheetRel>,
) -> MasterTxStyles {
    let defaults = MasterTxStyles::default();
    let Some(blk) = find_tag_blocks(master_xml, "txStyles").into_iter().next() else {
        return defaults;
    };
    let body = split_block(blk).1;
    let parse_lvls = |tag: &str| {
        find_tag_blocks(body, tag)
            .into_iter()
            .next()
            .map_or_else(HashMap::new, |b| {
                parse_lst_style(split_block(b).1, theme, rels)
            })
    };
    MasterTxStyles {
        title: parse_tx_style_def(body, "titleStyle", theme, defaults.title),
        body: parse_tx_style_def(body, "bodyStyle", theme, defaults.body.clone()),
        other: parse_tx_style_def(body, "otherStyle", theme, defaults.other),
        default_levels: HashMap::new(),
        title_levels: parse_lvls("titleStyle"),
        body_levels: parse_lvls("bodyStyle"),
        other_levels: parse_lvls("otherStyle"),
        placeholders: crate::pptx::text::placeholders::PlaceholderStyles::default(),
    }
}

#[must_use]
pub fn collect_placeholder_anchors(layout_xml: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Some(tree) = find_tag_blocks(layout_xml, "spTree").into_iter().next() else {
        return map;
    };
    for sp in find_tag_blocks(split_block(tree).1, "sp") {
        let body = split_block(sp).1;
        let Some(ph) = find_tag_blocks(body, "ph").into_iter().next() else {
            continue;
        };
        let ph_attrs = split_block(ph).0;
        let ph_type = find_attr(ph_attrs, "type")
            .unwrap_or("body")
            .to_ascii_lowercase();
        let ph_idx = find_attr(ph_attrs, "idx");
        if let Some(anchor) = parse_body_props(body).anchor {
            if let Some(idx) = ph_idx {
                map.insert(format!("{ph_type}:{idx}"), anchor.clone());
                map.entry(format!("idx:{idx}"))
                    .or_insert_with(|| anchor.clone());
            }
            map.entry(ph_type).or_insert(anchor);
        }
    }
    map
}
