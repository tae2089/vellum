//! PPTX images (`p:pic`), chart refs (`c:chart`), and slide comments (#3886).

use std::collections::HashMap;

use serde::Serialize;

use crate::pptx::ancestors::read_text_opt;
use crate::pptx::shapes_geom::{BoxPt, DEFAULT_BOX, read_box_from_xfrm};
use crate::pptx::theme::{PptxThemeColors, resolve_drawing_color, split_block};
use crate::pptx::types::{
    PptxAdjustments, PptxDashStyle, PptxEdgeEffects, PptxGradientFill, PptxPatternFill,
    PptxPictureBrush, PptxShapeLink, PptxSides, PptxStrokeGeometry,
};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xlsx::zip::{ZipEntryMeta, ZipReadBudget};
use crate::xml_stream::{decode_entities_bounded, find_attr};

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PptxSrcRect {
    pub l: f64,
    pub t: f64,
    pub r: f64,
    pub b: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PptxPictureEffect {
    Gray,
    Lum { bright: f64, contrast: f64 },
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxImage {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub media_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub src_rect: Option<PptxSrcRect>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opacity: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub corrections: Option<Vec<PptxPictureEffect>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stroke_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stroke_width: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rot: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shape_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill_gradient: Option<PptxGradientFill>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill_pattern: Option<PptxPatternFill>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill_image: Option<PptxPictureBrush>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill_rect: Option<PptxSides>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dash_style: Option<PptxDashStyle>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stroke_gradient: Option<PptxGradientFill>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub double_stroke: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stroke_geometry: Option<PptxStrokeGeometry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flip_h: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flip_v: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub adjustments: Option<PptxAdjustments>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edge_effects: Option<PptxEdgeEffects>,
    #[serde(flatten)]
    pub link: PptxShapeLink,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxChartRef {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub chart_xml: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chart_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_shapes_xml: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_shapes_images: Option<std::collections::BTreeMap<String, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub omitted_user_shapes: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PptxCommentRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PptxCommentColor {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PptxCommentKind {
    #[serde(rename = "type")]
    pub kind_type: &'static str,
    pub contents: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxComment {
    pub id: String,
    pub page_index: usize,
    pub author: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_at: Option<String>,
    pub rect: PptxCommentRect,
    pub color: PptxCommentColor,
    pub kind: PptxCommentKind,
}

fn parse_pct_clamped(attrs: &str, key: &str, min: f64, max: f64) -> f64 {
    find_attr(attrs, key)
        .and_then(|raw| {
            let s = raw.trim();
            if let Some(p) = s.strip_suffix('%') {
                p.parse::<f64>().ok().map(|v| v / 100.0)
            } else {
                s.parse::<f64>().ok().map(|v| v / 100_000.0)
            }
        })
        .map_or(0.0, |v| v.clamp(min, max))
}

fn parse_src_rect(blip_fill_body: &str) -> Option<PptxSrcRect> {
    let sr = find_tag_blocks(blip_fill_body, "srcRect")
        .into_iter()
        .next()?;
    let attrs = split_block(sr).0;
    let l = parse_pct_clamped(attrs, "l", -10.0, 10.0);
    let t = parse_pct_clamped(attrs, "t", -10.0, 10.0);
    let r = parse_pct_clamped(attrs, "r", -10.0, 10.0);
    let b = parse_pct_clamped(attrs, "b", -10.0, 10.0);
    (l != 0.0 || t != 0.0 || r != 0.0 || b != 0.0).then_some(PptxSrcRect { l, t, r, b })
}

fn parse_pic_effects(blip_body: &str) -> (Option<f64>, Option<Vec<PptxPictureEffect>>) {
    let opacity = find_tag_blocks(blip_body, "alphaModFix")
        .into_iter()
        .next()
        .map(|a| parse_pct_clamped(split_block(a).0, "amt", 0.0, 1.0));
    let mut effects = Vec::new();
    if !find_tag_blocks(blip_body, "grayscl").is_empty() {
        effects.push(PptxPictureEffect::Gray);
    }
    for lum in find_tag_blocks(blip_body, "lum") {
        let a = split_block(lum).0;
        effects.push(PptxPictureEffect::Lum {
            bright: parse_pct_clamped(a, "bright", -1.0, 1.0),
            contrast: parse_pct_clamped(a, "contrast", -1.0, 1.0),
        });
    }
    (opacity, (!effects.is_empty()).then_some(effects))
}

pub(crate) fn parse_pic(
    pic_body: &str,
    theme: &PptxThemeColors,
    rels: &HashMap<String, SheetRel>,
) -> Option<(BoxPt, PptxImage)> {
    let sp_pr_body = find_tag_blocks(pic_body, "spPr")
        .into_iter()
        .next()
        .map_or("", |sp_pr| split_block(sp_pr).1);
    let xfrm_blk = find_tag_blocks(sp_pr_body, "xfrm").into_iter().next();
    let rot = xfrm_blk.and_then(|x| crate::pptx::shapes_geom::parse_xfrm_rot_deg(split_block(x).0));
    let raw_box = xfrm_blk
        .and_then(|xfrm| read_box_from_xfrm(split_block(xfrm).1))
        .unwrap_or(DEFAULT_BOX);
    let blip_fill = find_tag_blocks(pic_body, "blipFill").into_iter().next()?;
    let bf_body = split_block(blip_fill).1;
    let blip = find_tag_blocks(bf_body, "blip").into_iter().next()?;
    let (blip_attrs, blip_body) = split_block(blip);
    let rid = find_attr(blip_attrs, "r:embed").or_else(|| find_attr(blip_attrs, "embed"))?;
    let rel = rels.get(rid).filter(|r| !r.is_external)?;
    let src_rect = parse_src_rect(bf_body);
    let (opacity, corrections) = parse_pic_effects(blip_body);
    let stroke_color = find_tag_blocks(sp_pr_body, "ln")
        .into_iter()
        .next()
        .and_then(|ln| resolve_drawing_color(split_block(ln).1, theme));
    let stroke_width = find_tag_blocks(sp_pr_body, "ln")
        .into_iter()
        .next()
        .and_then(|ln| find_attr(split_block(ln).0, "w"))
        .and_then(|w| w.parse::<f64>().ok())
        .map(|w| w / 12_700.0);
    Some((
        raw_box,
        PptxImage {
            x: raw_box.x,
            y: raw_box.y,
            width: raw_box.w,
            height: raw_box.h,
            media_path: rel.target.clone(),
            src_rect,
            opacity,
            corrections,
            stroke_color,
            stroke_width,
            rot,
            ..PptxImage::default()
        },
    ))
}

pub(crate) fn parse_graphic_frame_chart(
    gf_body: &str,
    rels: &HashMap<String, SheetRel>,
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    budget: &mut ZipReadBudget,
    extra_media: &mut Vec<String>,
) -> Result<Option<(BoxPt, PptxChartRef)>, crate::pptx::types::PptxParseError> {
    let Some(chart_blk) = find_tag_blocks(gf_body, "chart").into_iter().next() else {
        return Ok(None);
    };
    let Some(rid) = find_attr(split_block(chart_blk).0, "r:id") else {
        return Ok(None);
    };
    let Some(rel) = rels.get(rid).filter(|r| !r.is_external) else {
        return Ok(None);
    };
    let Some(xfrm) = find_tag_blocks(gf_body, "xfrm").into_iter().next() else {
        return Ok(None);
    };
    let Some(raw_box) = read_box_from_xfrm(split_block(xfrm).1) else {
        return Ok(None);
    };
    let Some(chart_xml) =
        crate::pptx::ancestors::read_text_checked(bytes, entries, &rel.target, budget)?
    else {
        return Ok(None);
    };
    let (user_shapes_xml, user_shapes_images, omitted_user_shapes) =
        crate::pptx::chart_extras::resolve_chart_user_shapes(
            &chart_xml,
            &rel.target,
            bytes,
            entries,
            budget,
            extra_media,
        );
    Ok(Some((
        raw_box,
        PptxChartRef {
            x: raw_box.x,
            y: raw_box.y,
            width: raw_box.w,
            height: raw_box.h,
            chart_xml,
            chart_path: Some(rel.target.clone()),
            user_shapes_xml,
            user_shapes_images,
            omitted_user_shapes,
        },
    )))
}

pub(crate) fn parse_comment_authors(
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    pres_rels: &HashMap<String, SheetRel>,
    budget: &mut ZipReadBudget,
) -> HashMap<String, String> {
    let path = pres_rels
        .values()
        .find(|r| !r.is_external && r.rel_type.ends_with("/commentAuthors"))
        .map_or("ppt/commentAuthors.xml", |r| r.target.as_str());
    let Some(xml) = read_text_opt(bytes, entries, path, budget) else {
        return HashMap::new();
    };
    let mut map = HashMap::new();
    for a in find_tag_blocks(&xml, "cmAuthor") {
        let attrs = split_block(a).0;
        let Some(id) = find_attr(attrs, "id") else {
            continue;
        };
        if let Some(name) = find_attr(attrs, "name").or_else(|| find_attr(attrs, "initials")) {
            map.insert(id.to_string(), name.to_string());
        }
    }
    map
}

fn comment_coord(attrs: &str, axis: &str, extent: f64, fallback: f64) -> f64 {
    let raw = find_attr(attrs, axis).and_then(|v| v.parse::<f64>().ok());
    let norm = raw
        .filter(|v| v.is_finite() && extent > 0.0)
        .map_or(fallback, |v| (v / 8.0) / extent);
    norm.clamp(0.0, 0.95)
}

#[allow(clippy::implicit_hasher, clippy::too_many_arguments)]
pub(crate) fn parse_slide_comments(
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    slide_rels: &HashMap<String, SheetRel>,
    authors: &HashMap<String, String>,
    page_index: usize,
    slide_w: f64,
    slide_h: f64,
    budget: &mut ZipReadBudget,
) -> Vec<PptxComment> {
    let Some(path) = slide_rels
        .values()
        .find(|r| {
            !r.is_external
                && (r.rel_type.ends_with("/comments")
                    || r.target.to_ascii_lowercase().starts_with("ppt/comments/"))
        })
        .map(|r| r.target.as_str())
    else {
        return Vec::new();
    };
    let Some(xml) = read_text_opt(bytes, entries, path, budget) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut decode_budget = 0usize;
    for cm in find_tag_blocks(&xml, "cm") {
        let (attrs, body) = split_block(cm);
        let raw_text = find_tag_blocks(body, "text")
            .into_iter()
            .next()
            .map_or("", |t| split_block(t).1);
        let contents = decode_entities_bounded(raw_text, &mut decode_budget)
            .unwrap_or_else(|_| raw_text.to_string())
            .trim()
            .to_string();
        if contents.is_empty() {
            continue;
        }
        let author = find_attr(attrs, "authorId").and_then(|id| authors.get(id).cloned());
        let created_at = find_attr(attrs, "dt").map(str::to_string);
        let pos_attrs = find_tag_blocks(body, "pos")
            .into_iter()
            .next()
            .map_or("", |p| split_block(p).0);
        let idx = out.len();
        #[allow(clippy::cast_precision_loss)]
        let fallback_y = 0.08 + (idx as f64) * 0.06;
        out.push(PptxComment {
            id: format!("pptx-comment-{page_index}-{idx}"),
            page_index,
            author,
            created_at,
            rect: PptxCommentRect {
                x: comment_coord(pos_attrs, "x", slide_w, 0.9),
                y: comment_coord(pos_attrs, "y", slide_h, fallback_y),
                width: 0.035,
                height: 0.045,
            },
            color: PptxCommentColor {
                r: 245,
                g: 158,
                b: 11,
                a: 255,
            },
            kind: PptxCommentKind {
                kind_type: "note",
                contents,
            },
        });
    }
    out
}
