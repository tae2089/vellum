//! PPTX shape tree walker: preset/custom shapes, groups, connectors, fills/strokes (#3883).

use std::collections::HashMap;

use crate::pptx::media::{PptxChartRef, PptxImage, parse_graphic_frame_chart, parse_pic};
pub use crate::pptx::shapes_geom::{BoxPt, GroupTransform};
use crate::pptx::shapes_geom::{
    DEFAULT_BOX, direct_child_blocks, is_pptx_node_hidden, parse_custom_geom, parse_emu_pt,
    parse_stroke, read_box_from_xfrm,
};
use crate::pptx::tables::{PptxTable, PptxTablePalette, parse_graphic_frame_table};
use crate::pptx::text::{parse_body_props, parse_rich_paragraphs};
use crate::pptx::theme::{
    PptxThemeColors, parse_gradient_fill, parse_pattern_fill, resolve_drawing_color, split_block,
};
use crate::pptx::types::{PptxConnector, PptxParseError, PptxSlideElement, PptxTextBox};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xlsx::zip::{ZipEntryMeta, ZipReadBudget};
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
}

impl Default for MasterTxStyles {
    fn default() -> Self {
        Self {
            title: TxStyleDef {
                font_size: 32.0,
                bold: true,
                color: "#0f172a".to_string(),
            },
            body: TxStyleDef {
                font_size: 16.0,
                bold: false,
                color: "#0f172a".to_string(),
            },
            other: TxStyleDef {
                font_size: 16.0,
                bold: false,
                color: "#0f172a".to_string(),
            },
        }
    }
}

fn parse_tx_style_def(
    tx_styles_body: &str,
    tag: &str,
    theme: &PptxThemeColors,
    fallback: TxStyleDef,
) -> TxStyleDef {
    let Some(blk) = find_tag_blocks(tx_styles_body, tag).into_iter().next() else {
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
    let (attrs, body) = split_block(def_rpr);
    let font_size = find_attr(attrs, "sz")
        .and_then(|s| s.parse::<f64>().ok())
        .map_or(fallback.font_size, |sz| sz / 100.0);
    let bold = find_attr(attrs, "b").map_or(fallback.bold, |b| b == "1" || b == "true");
    let color = resolve_drawing_color(body, theme).unwrap_or(fallback.color);
    TxStyleDef {
        font_size,
        bold,
        color,
    }
}

#[must_use]
pub fn parse_master_tx_styles(master_xml: &str, theme: &PptxThemeColors) -> MasterTxStyles {
    let defaults = MasterTxStyles::default();
    let Some(blk) = find_tag_blocks(master_xml, "txStyles").into_iter().next() else {
        return defaults;
    };
    let body = split_block(blk).1;
    let body_default = TxStyleDef {
        font_size: 16.0,
        bold: false,
        color: "#0f172a".to_string(),
    };
    let other_default = body_default.clone();
    MasterTxStyles {
        title: parse_tx_style_def(body, "titleStyle", theme, defaults.title),
        body: parse_tx_style_def(body, "bodyStyle", theme, body_default),
        other: parse_tx_style_def(body, "otherStyle", theme, other_default),
    }
}

#[must_use]
pub fn collect_placeholder_boxes(layout_xml: &str) -> HashMap<String, BoxPt> {
    let mut map = HashMap::new();
    let Some(tree) = find_tag_blocks(layout_xml, "spTree").into_iter().next() else {
        return map;
    };
    for sp in find_tag_blocks(split_block(tree).1, "sp") {
        let body = split_block(sp).1;
        let Some(ph) = find_tag_blocks(body, "ph").into_iter().next() else {
            continue;
        };
        let ph_type = find_attr(split_block(ph).0, "type").unwrap_or("body");
        if let Some(sp_pr) = find_tag_blocks(body, "spPr").into_iter().next()
            && let Some(xfrm) = find_tag_blocks(split_block(sp_pr).1, "xfrm")
                .into_iter()
                .next()
            && let Some(b) = read_box_from_xfrm(split_block(xfrm).1)
        {
            map.insert(ph_type.to_ascii_lowercase(), b);
        }
    }
    map
}

#[derive(Debug)]
pub struct SlideWalkOut<'a> {
    pub boxes: &'a mut Vec<PptxTextBox>,
    pub connectors: &'a mut Vec<PptxConnector>,
    pub images: &'a mut Vec<PptxImage>,
    pub tables: &'a mut Vec<PptxTable>,
    pub charts: &'a mut Vec<PptxChartRef>,
    pub elements: &'a mut Vec<PptxSlideElement>,
    pub zip_bytes: &'a [u8],
    pub zip_entries: &'a [ZipEntryMeta],
    pub budget: &'a mut ZipReadBudget,
}

#[allow(
    clippy::too_many_arguments,
    clippy::implicit_hasher,
    clippy::too_many_lines
)]
pub fn walk_shape_tree(
    sp_tree_body: &str,
    transform: GroupTransform,
    theme: &PptxThemeColors,
    placeholders: &HashMap<String, BoxPt>,
    tx_styles: &MasterTxStyles,
    rels: &HashMap<String, SheetRel>,
    table_styles: &HashMap<String, PptxTablePalette>,
    skip_placeholders: bool,
    shape_count: &mut usize,
    max_shapes: usize,
    out: &mut SlideWalkOut<'_>,
) -> Result<(), PptxParseError> {
    for (kind, blk) in direct_child_blocks(sp_tree_body) {
        let body = split_block(blk).1;
        if is_pptx_node_hidden(body) {
            continue;
        }
        if kind == "pic" {
            if let Some((raw_box, mut img)) = parse_pic(body, theme, rels) {
                let b = transform.map(raw_box);
                img.x = b.x;
                img.y = b.y;
                img.width = b.w;
                img.height = b.h;
                out.images.push(img.clone());
                out.elements.push(PptxSlideElement::Image(img));
            }
            continue;
        }
        if kind == "graphicFrame" {
            if let Some((raw_box, mut tbl)) = parse_graphic_frame_table(body, theme, table_styles) {
                let b = transform.map(raw_box);
                tbl.x = b.x;
                tbl.y = b.y;
                tbl.width = b.w;
                tbl.height = b.h;
                out.tables.push(tbl.clone());
                out.elements.push(PptxSlideElement::Table(Box::new(tbl)));
            } else if let Some((raw_box, mut ch)) =
                parse_graphic_frame_chart(body, rels, out.zip_bytes, out.zip_entries, out.budget)
            {
                let b = transform.map(raw_box);
                ch.x = b.x;
                ch.y = b.y;
                ch.width = b.w;
                ch.height = b.h;
                out.charts.push(ch.clone());
                out.elements.push(PptxSlideElement::Chart(ch));
            }
            continue;
        }
        if kind == "grpSp" {
            let grp_xfrm = find_tag_blocks(body, "grpSpPr")
                .into_iter()
                .next()
                .and_then(|g| find_tag_blocks(split_block(g).1, "xfrm").into_iter().next())
                .map_or("", |x| split_block(x).1);
            let outer = read_box_from_xfrm(grp_xfrm).unwrap_or(BoxPt {
                x: 0.0,
                y: 0.0,
                w: 0.0,
                h: 0.0,
            });
            let ch_off = find_tag_blocks(grp_xfrm, "chOff")
                .into_iter()
                .next()
                .map_or((0.0, 0.0), |c| {
                    let a = split_block(c).0;
                    (
                        parse_emu_pt(a, "x").unwrap_or(0.0),
                        parse_emu_pt(a, "y").unwrap_or(0.0),
                    )
                });
            let ch_ext = find_tag_blocks(grp_xfrm, "chExt")
                .into_iter()
                .next()
                .map_or((outer.w, outer.h), |c| {
                    let a = split_block(c).0;
                    (
                        parse_emu_pt(a, "cx").unwrap_or(outer.w),
                        parse_emu_pt(a, "cy").unwrap_or(outer.h),
                    )
                });
            let child_tf = transform.compose(outer, ch_off, ch_ext);
            let inner_after_grp = find_tag_blocks(body, "grpSpPr")
                .into_iter()
                .next()
                .and_then(|g| body.find(g).map(|i| &body[i + g.len()..]))
                .unwrap_or(body);
            walk_shape_tree(
                inner_after_grp,
                child_tf,
                theme,
                placeholders,
                tx_styles,
                rels,
                table_styles,
                skip_placeholders,
                shape_count,
                max_shapes,
                out,
            )?;
            continue;
        }
        if kind == "cxnSp" {
            let sp_pr_body = find_tag_blocks(body, "spPr")
                .into_iter()
                .next()
                .map_or("", |b| split_block(b).1);
            let Some(raw_box) = find_tag_blocks(sp_pr_body, "xfrm")
                .into_iter()
                .next()
                .and_then(|x| read_box_from_xfrm(split_block(x).1))
            else {
                continue;
            };
            *shape_count += 1;
            if *shape_count > max_shapes {
                return Err(PptxParseError::document_open_failed(format!(
                    "PPTX shape count ({shape_count}) exceeds safety limit ({max_shapes})."
                )));
            }
            let b = transform.map(raw_box);
            let connector_type = find_tag_blocks(sp_pr_body, "prstGeom")
                .into_iter()
                .next()
                .and_then(|g| find_attr(split_block(g).0, "prst"))
                .unwrap_or("line")
                .to_string();
            let (stroke_color, stroke_width, head_end, tail_end) = parse_stroke(sp_pr_body, theme);
            let conn = PptxConnector {
                x: b.x,
                y: b.y,
                width: b.w,
                height: b.h,
                connector_type,
                stroke_color,
                stroke_width,
                head_end,
                tail_end,
            };
            out.connectors.push(conn.clone());
            out.elements.push(PptxSlideElement::Connector(conn));
            continue;
        }
        let ph_type = find_tag_blocks(body, "ph").into_iter().next().map(|p| {
            find_attr(split_block(p).0, "type")
                .unwrap_or("body")
                .to_ascii_lowercase()
        });
        if skip_placeholders && ph_type.is_some() {
            continue;
        }
        let is_title = matches!(ph_type.as_deref(), Some("title" | "ctrtitle"));
        let sp_pr_body = find_tag_blocks(body, "spPr")
            .into_iter()
            .next()
            .map_or("", |b| split_block(b).1);
        let raw_box = find_tag_blocks(sp_pr_body, "xfrm")
            .into_iter()
            .next()
            .and_then(|x| read_box_from_xfrm(split_block(x).1))
            .or_else(|| {
                ph_type
                    .as_deref()
                    .and_then(|t| placeholders.get(t).copied())
            });
        let has_explicit_box = raw_box.is_some();
        let raw_box = raw_box.unwrap_or(DEFAULT_BOX);
        *shape_count += 1;
        if *shape_count > max_shapes {
            return Err(PptxParseError::document_open_failed(format!(
                "PPTX shape count ({shape_count}) exceeds safety limit ({max_shapes})."
            )));
        }
        let b = transform.map(raw_box);
        let custom_geom = parse_custom_geom(sp_pr_body);
        let shape_type = if custom_geom.is_some() {
            Some("custom".to_string())
        } else {
            find_tag_blocks(sp_pr_body, "prstGeom")
                .into_iter()
                .next()
                .and_then(|g| find_attr(split_block(g).0, "prst"))
                .map(str::to_string)
        };
        let mut fill_color = None;
        let mut fill_gradient = None;
        let mut fill_pattern = None;
        if let Some(patt) = find_tag_blocks(sp_pr_body, "pattFill").into_iter().next()
            && let Some((blended, p)) = parse_pattern_fill(patt, theme)
        {
            fill_color = Some(blended);
            fill_pattern = Some(p);
        } else if let Some(grad) = find_tag_blocks(sp_pr_body, "gradFill").into_iter().next() {
            fill_gradient = parse_gradient_fill(grad, theme);
        } else if let Some(solid) = find_tag_blocks(sp_pr_body, "solidFill").into_iter().next() {
            fill_color = resolve_drawing_color(split_block(solid).1, theme);
        }
        let (stroke_color, stroke_width, _, _) = parse_stroke(sp_pr_body, theme);
        let paragraphs = parse_rich_paragraphs(body, theme, ph_type.as_deref(), tx_styles, rels);
        let has_visible_text = paragraphs.iter().any(|p| !p.text.trim().is_empty());
        if !has_explicit_box
            && !has_visible_text
            && fill_color.is_none()
            && fill_gradient.is_none()
            && fill_pattern.is_none()
            && stroke_color.is_none()
            && custom_geom.is_none()
        {
            *shape_count -= 1;
            continue;
        }
        let bp = parse_body_props(body);
        let tb = PptxTextBox {
            x: b.x,
            y: b.y,
            width: b.w,
            height: b.h,
            paragraphs,
            fill_color,
            fill_gradient,
            fill_pattern,
            stroke_color,
            stroke_width,
            shape_type,
            custom_geom,
            insets: bp.insets,
            anchor: bp.anchor,
            vert: bp.vert,
            num_col: bp.num_col,
            no_wrap: bp.no_wrap,
            font_scale: bp.font_scale,
            body_text: bp.body_text,
            is_title: is_title.then_some(true),
        };
        out.boxes.push(tb.clone());
        out.elements.push(PptxSlideElement::TextBox(Box::new(tb)));
    }
    Ok(())
}
