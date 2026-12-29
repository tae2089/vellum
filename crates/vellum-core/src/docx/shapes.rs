//! DOCX drawing shape and textbox parser matching `docx-notes.ts`, `docx-anchor.ts`, `textbox.ts` (#3904).

use std::collections::HashMap;

use serde::Serialize;

use crate::docx::media::drawing_is_hidden;
use crate::docx::numbering::DocxNumbering;
use crate::docx::paragraphs::{strip_alternate_content, strip_deleted_revisions};
use crate::docx::shape_groups::{DocxGroupMember, parse_group_from_drawing};
pub use crate::docx::shape_textbox::DocxTextboxParagraph;
use crate::docx::shape_textbox::parse_textbox_content;
use crate::docx::styles::ParsedStyles;
use crate::docx::table_types::DocxTable;
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::find_attr;

const EMU_PER_PT: f64 = 12_700.0;

mod anchor;
mod style;

pub(crate) use anchor::parse_anchor;
pub use anchor::{DocxAnchor, DocxAnchorVertical};
pub(crate) use style::drawing_transform;
pub use style::{DocxShapeStyle, DocxShapeThemeSource, DrawingTransform};
use style::{first_tag, own_shape_properties, parse_shape_style, shape_colors};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxTextboxInsets {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxTextboxContent {
    pub paragraphs: Vec<DocxTextboxParagraph>,
    pub insets: DocxTextboxInsets,
    pub anchor: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_fit: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vertical: Option<DocxTextboxVertical>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub stacked: bool,
    pub table_xml: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tables: Option<Vec<DocxTable>>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxTextboxVertical {
    pub direction: &'static str,
    pub sideways: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxShapeBlock {
    pub kind: &'static str,
    pub shape_type: String,
    pub width_pt: f64,
    pub height_pt: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stroke: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub anchor: Option<DocxAnchor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub textbox: Option<DocxTextboxContent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub members: Option<Vec<DocxGroupMember>>,
    #[serde(flatten)]
    pub transform: DrawingTransform,
    #[serde(flatten)]
    pub style: Option<DocxShapeStyle>,
    #[serde(rename = "themeSource", skip_serializing_if = "Option::is_none")]
    pub theme_source: Option<DocxShapeThemeSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_rot: Option<f64>,
}

fn emu_pt(raw: Option<&str>, fallback: f64) -> f64 {
    raw.and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite())
        .map_or(fallback, |v| v / EMU_PER_PT)
}

pub(crate) fn shape_extent(props: &str, outer: &str) -> (f64, f64) {
    let extent = first_tag(props, "xfrm")
        .and_then(|xfrm| first_tag(split_block(xfrm).1, "ext"))
        .or_else(|| first_tag(outer, "extent"));
    let attrs = extent.map_or("", |tag| split_block(tag).0);
    let size = |key, fallback| {
        let points = emu_pt(find_attr(attrs, key), fallback);
        if points > 0.0 { points } else { fallback }
    };
    (size("cx", 140.0), size("cy", 48.0))
}

fn shape_text(wsp: &str) -> Option<String> {
    use crate::xml_entities::{InvalidXmlCharPolicy, decode_xml_entities};

    let raw = split_block(first_tag(wsp, "txbx")?).1;
    let mut clean = std::borrow::Cow::Borrowed(raw);
    for table in find_tag_blocks(raw, "tbl") {
        clean = std::borrow::Cow::Owned(clean.replacen(table, "", 1));
    }
    let mut text = String::new();
    for tag in find_tag_blocks(&clean, "t") {
        let mut rest = split_block(tag).1;
        while let Some((before, cdata)) = rest.split_once("<![CDATA[") {
            text.push_str(&decode_xml_entities(before, InvalidXmlCharPolicy::Strip));
            let Some((literal, after)) = cdata.split_once("]]>") else {
                rest = cdata;
                break;
            };
            text.push_str(literal);
            rest = after;
        }
        text.push_str(&decode_xml_entities(rest, InvalidXmlCharPolicy::Strip));
    }
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn parse_single_wsp(
    wsp: &str,
    outer_body: &str,
    styles: &ParsedStyles,
    numbering: &mut DocxNumbering,
    rels: &HashMap<String, SheetRel>,
    run_count: &mut usize,
    max_runs: usize,
    media_paths: &mut Vec<String>,
) -> DocxShapeBlock {
    let wsp_body = split_block(wsp).1;
    let sp_pr = find_tag_blocks(wsp_body, "spPr")
        .into_iter()
        .next()
        .map_or(wsp_body, |b| split_block(b).1);
    let shape_type = find_tag_blocks(wsp_body, "prstGeom")
        .into_iter()
        .next()
        .and_then(|g| find_attr(split_block(g).0, "prst"))
        .unwrap_or("rect")
        .to_string();
    let props = own_shape_properties(sp_pr);
    let (width_pt, height_pt) = shape_extent(&props, outer_body);
    let colors = shape_colors(&props, wsp_body, styles.shape_theme.as_ref());
    let anchor = parse_anchor(outer_body);
    let mut textbox = parse_textbox_content(
        wsp_body,
        colors.text.as_deref(),
        styles,
        numbering,
        rels,
        run_count,
        max_runs,
        media_paths,
    );
    if let Some(box_content) = &mut textbox
        && !box_content.table_xml.is_empty()
        && colors.fill.is_none()
        && colors.stroke.is_none()
        && anchor.is_some()
    {
        box_content.auto_fit = Some(true);
    }
    let theme_source = (props.contains("schemeClr") || first_tag(wsp_body, "style").is_some())
        .then(|| DocxShapeThemeSource {
            sp_pr: props.to_string(),
            wsp: wsp_body.to_string(),
        });
    DocxShapeBlock {
        kind: "shape",
        shape_type,
        width_pt,
        height_pt,
        fill: colors.fill,
        stroke: colors.stroke,
        text: shape_text(wsp_body),
        anchor,
        textbox,
        members: None,
        transform: drawing_transform(&props),
        style: Some(parse_shape_style(&props, wsp_body)),
        theme_source,
        group_rot: None,
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn parse_drawing_shapes_with_media(
    p_xml: &str,
    styles: &ParsedStyles,
    numbering: &mut DocxNumbering,
    rels: &HashMap<String, SheetRel>,
    run_count: &mut usize,
    max_runs: usize,
    media_paths: &mut Vec<String>,
) -> Vec<DocxShapeBlock> {
    if !p_xml.contains("wsp") && !p_xml.contains("wgp") {
        return Vec::new();
    }
    let cleaned_ac = strip_alternate_content(p_xml);
    let cleaned = strip_deleted_revisions(&cleaned_ac);
    let mut out = Vec::new();
    let drawings = find_tag_blocks(&cleaned, "drawing");
    if drawings.is_empty() && cleaned.contains("wsp") {
        for wsp in find_tag_blocks(&cleaned, "wsp") {
            out.push(parse_single_wsp(
                wsp,
                &cleaned,
                styles,
                numbering,
                rels,
                run_count,
                max_runs,
                media_paths,
            ));
        }
        return out;
    }
    for drawing in drawings {
        let d_body = split_block(drawing).1;
        if drawing_is_hidden(d_body) {
            continue;
        }
        if first_tag(d_body, "wgp").is_some() {
            out.extend(parse_group_from_drawing(
                d_body,
                styles,
                numbering,
                rels,
                run_count,
                max_runs,
                media_paths,
            ));
            continue;
        }
        let Some(wsp) = find_tag_blocks(d_body, "wsp").into_iter().next() else {
            continue;
        };
        out.push(parse_single_wsp(
            wsp,
            d_body,
            styles,
            numbering,
            rels,
            run_count,
            max_runs,
            media_paths,
        ));
    }
    out
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn parse_drawing_shapes(
    p_xml: &str,
    styles: &ParsedStyles,
    numbering: &mut DocxNumbering,
    rels: &HashMap<String, SheetRel>,
    run_count: &mut usize,
    max_runs: usize,
) -> Vec<DocxShapeBlock> {
    let mut media_paths = Vec::new();
    parse_drawing_shapes_with_media(
        p_xml,
        styles,
        numbering,
        rels,
        run_count,
        max_runs,
        &mut media_paths,
    )
}
