//! PPTX shape tree walker: preset/custom shapes, groups, connectors, fills/strokes (#3883).

use std::collections::HashMap;

use crate::pptx::media::{PptxChartRef, PptxImage, parse_graphic_frame_chart, parse_pic};
pub use crate::pptx::shape_styles::{
    MasterTxStyles, TxStyleDef, collect_placeholder_anchors, collect_placeholder_boxes,
    parse_master_tx_styles,
};
use crate::pptx::shape_styles::{parse_p_style_refs, ph_lookup_key};
pub use crate::pptx::shapes_geom::{BoxPt, GroupTransform};
use crate::pptx::shapes_geom::{
    DEFAULT_BOX, direct_child_blocks, is_pptx_node_hidden, parse_custom_geom, parse_dash_style,
    parse_emu_pt, parse_stroke, parse_xfrm_rot_deg, read_box_from_xfrm,
    unwrap_alternate_content_body,
};
use crate::pptx::tables::{PptxTable, PptxTablePalette, parse_graphic_frame_table};
use crate::pptx::text::parse_rich_paragraphs;
use crate::pptx::text_props::parse_body_props;
use crate::pptx::theme::{
    PptxThemeColors, parse_gradient_fill, parse_pattern_fill, resolve_drawing_color, split_block,
};
use crate::pptx::types::{
    PptxConnector, PptxDashStyle, PptxParseError, PptxSlideElement, PptxTextBox,
};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xlsx::zip::{ZipEntryMeta, ZipReadBudget};
use crate::xml_stream::find_attr;

fn bump_shape(shape_count: &mut usize, max_shapes: usize) -> Result<(), PptxParseError> {
    *shape_count += 1;
    if *shape_count > max_shapes {
        return Err(PptxParseError::document_open_failed(format!(
            "PPTX shape count ({shape_count}) exceeds safety limit ({max_shapes})."
        )));
    }
    Ok(())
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
    pub extra_media: &'a mut Vec<String>,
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
    slide_number: usize,
    shape_count: &mut usize,
    max_shapes: usize,
    out: &mut SlideWalkOut<'_>,
) -> Result<(), PptxParseError> {
    for (kind, blk) in direct_child_blocks(sp_tree_body) {
        if kind == "AlternateContent" {
            let unwrapped = unwrap_alternate_content_body(blk);
            if !unwrapped.is_empty() {
                walk_shape_tree(
                    unwrapped,
                    transform,
                    theme,
                    placeholders,
                    tx_styles,
                    rels,
                    table_styles,
                    skip_placeholders,
                    slide_number,
                    shape_count,
                    max_shapes,
                    out,
                )?;
            }
            continue;
        }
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
                out.elements.push(PptxSlideElement::Image(Box::new(img)));
            }
            continue;
        }
        if kind == "graphicFrame" {
            if let Some((raw_box, mut tbl)) =
                parse_graphic_frame_table(body, theme, table_styles, rels)
            {
                let b = transform.map(raw_box);
                tbl.x = b.x;
                tbl.y = b.y;
                tbl.width = b.w;
                tbl.height = b.h;
                out.tables.push(tbl.clone());
                out.elements.push(PptxSlideElement::Table(Box::new(tbl)));
            } else if let Some((raw_box, mut ch)) = parse_graphic_frame_chart(
                body,
                rels,
                out.zip_bytes,
                out.zip_entries,
                out.budget,
                out.extra_media,
            )? {
                let b = transform.map(raw_box);
                ch.x = b.x;
                ch.y = b.y;
                ch.width = b.w;
                ch.height = b.h;
                out.charts.push(ch.clone());
                out.elements.push(PptxSlideElement::Chart(ch));
            } else if !find_tag_blocks(body, "oleObj").is_empty()
                && let Some(blip) = find_tag_blocks(body, "blip").into_iter().next()
                && let Some(rid) = {
                    let a = split_block(blip).0;
                    find_attr(a, "r:embed").or_else(|| find_attr(a, "embed"))
                }
                && let Some(rel) = rels.get(rid).filter(|r| !r.is_external)
            {
                let raw_box = find_tag_blocks(body, "xfrm")
                    .into_iter()
                    .next()
                    .and_then(|x| read_box_from_xfrm(split_block(x).1))
                    .unwrap_or(DEFAULT_BOX);
                let b = transform.map(raw_box);
                let img = PptxImage {
                    x: b.x,
                    y: b.y,
                    width: b.w,
                    height: b.h,
                    media_path: rel.target.clone(),
                    ..PptxImage::default()
                };
                out.images.push(img.clone());
                out.elements.push(PptxSlideElement::Image(Box::new(img)));
            }
            continue;
        }
        if kind == "grpSp" {
            bump_shape(shape_count, max_shapes)?;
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
            let inner_after = find_tag_blocks(body, "grpSpPr")
                .into_iter()
                .next()
                .and_then(|g| body.find(g).map(|i| &body[i + g.len()..]))
                .unwrap_or(body);
            walk_shape_tree(
                inner_after,
                child_tf,
                theme,
                placeholders,
                tx_styles,
                rels,
                table_styles,
                skip_placeholders,
                slide_number,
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
            bump_shape(shape_count, max_shapes)?;
            let b = transform.map(raw_box);
            let connector_type = find_tag_blocks(sp_pr_body, "prstGeom")
                .into_iter()
                .next()
                .and_then(|g| find_attr(split_block(g).0, "prst"))
                .unwrap_or("line")
                .to_string();
            let (_, ln_ref, _) = parse_p_style_refs(body, theme);
            let (mut stroke_color, stroke_width, head_end, tail_end) =
                parse_stroke(sp_pr_body, theme);
            if stroke_color.is_none() {
                stroke_color = ln_ref;
            }
            let conn = PptxConnector {
                x: b.x,
                y: b.y,
                width: b.w,
                height: b.h,
                connector_type: Some(connector_type),
                stroke_color,
                stroke_width,
                head_end,
                tail_end,
                ..PptxConnector::default()
            };
            out.connectors.push(conn.clone());
            out.elements.push(PptxSlideElement::Connector(Box::new(conn)));
            continue;
        }
        let ph_info = find_tag_blocks(body, "ph").into_iter().next().map(|p| {
            let a = split_block(p).0;
            (
                find_attr(a, "type").unwrap_or("body").to_ascii_lowercase(),
                find_attr(a, "idx").map(str::to_string),
            )
        });
        if skip_placeholders && ph_info.is_some() {
            continue;
        }
        let ph_type = ph_info.as_ref().map(|(t, _)| t.as_str());
        let ph_idx = ph_info.as_ref().and_then(|(_, i)| i.as_deref());
        let is_title = matches!(ph_type, Some("title" | "ctrtitle"));
        let sp_pr_body = find_tag_blocks(body, "spPr")
            .into_iter()
            .next()
            .map_or("", |b| split_block(b).1);
        let xfrm_blk = find_tag_blocks(sp_pr_body, "xfrm").into_iter().next();
        let rot = xfrm_blk.and_then(|x| parse_xfrm_rot_deg(split_block(x).0));
        let raw_box = xfrm_blk
            .and_then(|x| read_box_from_xfrm(split_block(x).1))
            .or_else(|| {
                let t = ph_type?;
                placeholders
                    .get(&ph_lookup_key(t, ph_idx))
                    .or_else(|| ph_idx.and_then(|i| placeholders.get(&format!("idx:{i}"))))
                    .or_else(|| placeholders.get(t))
                    .copied()
            });
        let has_explicit_box = raw_box.is_some();
        let raw_box = raw_box.unwrap_or(DEFAULT_BOX);
        bump_shape(shape_count, max_shapes)?;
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
        let (fill_ref, ln_ref, font_ref) = parse_p_style_refs(body, theme);
        let mut fill_color = None;
        let mut fill_gradient = None;
        let mut fill_pattern = None;
        let mut fill_image_path = None;
        let explicit_no_fill = !find_tag_blocks(sp_pr_body, "noFill").is_empty();
        if let Some(patt) = find_tag_blocks(sp_pr_body, "pattFill").into_iter().next()
            && let Some((blended, p)) = parse_pattern_fill(patt, theme)
        {
            fill_color = Some(blended);
            fill_pattern = Some(p);
        } else if let Some(grad) = find_tag_blocks(sp_pr_body, "gradFill").into_iter().next() {
            fill_gradient = parse_gradient_fill(grad, theme);
        } else if let Some(solid) = find_tag_blocks(sp_pr_body, "solidFill").into_iter().next() {
            fill_color = resolve_drawing_color(split_block(solid).1, theme);
        } else if let Some(bf) = find_tag_blocks(sp_pr_body, "blipFill").into_iter().next()
            && let Some(blip) = find_tag_blocks(split_block(bf).1, "blip")
                .into_iter()
                .next()
            && let Some(rid) = {
                let a = split_block(blip).0;
                find_attr(a, "r:embed").or_else(|| find_attr(a, "embed"))
            }
            && let Some(rel) = rels.get(rid).filter(|r| !r.is_external)
        {
            out.extra_media.push(rel.target.to_ascii_lowercase());
            fill_image_path = Some(rel.target.clone());
        } else if !explicit_no_fill {
            fill_color = fill_ref;
        }
        let (mut stroke_color, stroke_width, _, _) = parse_stroke(sp_pr_body, theme);
        if stroke_color.is_none() && find_tag_blocks(sp_pr_body, "ln").is_empty() {
            stroke_color = ln_ref;
        }
        let dash_style = parse_dash_style(sp_pr_body).map(PptxDashStyle::Preset);
        let paragraphs = parse_rich_paragraphs(
            body,
            theme,
            ph_type,
            ph_idx,
            tx_styles,
            font_ref.as_deref(),
            rels,
            slide_number,
        );
        for p in &paragraphs {
            if let Some(ref bip) = p.bullet_image_path {
                out.extra_media.push(bip.to_ascii_lowercase());
            }
        }
        let has_visible_text = paragraphs.iter().any(|p| !p.text.trim().is_empty());
        if !has_explicit_box
            && !has_visible_text
            && fill_color.is_none()
            && fill_gradient.is_none()
            && fill_pattern.is_none()
            && fill_image_path.is_none()
            && stroke_color.is_none()
            && custom_geom.is_none()
        {
            *shape_count -= 1;
            continue;
        }
        let bp = tx_styles
            .placeholders
            .inherit_body(parse_body_props(body), ph_type, ph_idx);
        let tb = PptxTextBox {
            x: b.x,
            y: b.y,
            width: b.w,
            height: b.h,
            paragraphs,
            fill_color,
            fill_gradient,
            fill_pattern,
            fill_image_path,
            stroke_color,
            stroke_width,
            dash_style,
            rot,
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
            ..PptxTextBox::default()
        };
        out.boxes.push(tb.clone());
        out.elements.push(PptxSlideElement::TextBox(Box::new(tb)));
    }
    Ok(())
}
