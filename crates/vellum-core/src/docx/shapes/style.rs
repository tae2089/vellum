use std::sync::OnceLock;

use serde::Serialize;

use crate::pptx::theme::{
    PptxThemeColors, parse_gradient_fill, resolve_drawing_color, split_block,
};
use crate::pptx::types::PptxGradientFill;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::find_attr;

use super::EMU_PER_PT;

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DrawingTransform {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rot: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flip_h: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flip_v: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxShapeStyle {
    pub text_align: &'static str,
    pub vertical: bool,
    pub stroke_width: f64,
    pub gradient: Option<PptxGradientFill>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxShapeThemeSource {
    pub sp_pr: String,
    pub wsp: String,
}

pub(super) fn first_tag<'a>(xml: &'a str, name: &str) -> Option<&'a str> {
    find_tag_blocks(xml, name).into_iter().next()
}

pub(crate) fn drawing_transform(props: &str) -> DrawingTransform {
    let attrs = first_tag(props, "xfrm").map_or("", |tag| split_block(tag).0);
    let flag = |key| matches!(find_attr(attrs, key), Some("1" | "true")).then_some(true);
    DrawingTransform {
        rot: find_attr(attrs, "rot")
            .and_then(|n| n.parse::<f64>().ok())
            .filter(|n| n.is_finite() && *n != 0.0)
            .map(|n| n / 60_000.0),
        flip_h: flag("flipH"),
        flip_v: flag("flipV"),
    }
}

fn office_theme() -> &'static PptxThemeColors {
    static THEME: OnceLock<PptxThemeColors> = OnceLock::new();
    THEME.get_or_init(|| {
        let mut theme = PptxThemeColors::with_defaults();
        for (key, hex) in [
            ("dk1", "#000000"),
            ("tx1", "#000000"),
            ("dk2", "#44546a"),
            ("tx2", "#44546a"),
            ("lt2", "#e7e6e6"),
            ("bg2", "#e7e6e6"),
            ("accent1", "#4472c4"),
            ("accent2", "#ed7d31"),
            ("accent3", "#a5a5a5"),
            ("accent4", "#ffc000"),
            ("accent5", "#5b9bd5"),
            ("accent6", "#70ad47"),
            ("hlink", "#0563c1"),
            ("folhlink", "#954f72"),
        ] {
            theme.colors.insert(key.to_string(), hex.to_string());
        }
        theme
    })
}

pub(super) fn parse_shape_style(props: &str, body: &str) -> DocxShapeStyle {
    static GRADIENT_THEME: OnceLock<PptxThemeColors> = OnceLock::new();
    let stroke_width = first_tag(props, "ln")
        .and_then(|line| find_attr(split_block(line).0, "w"))
        .and_then(|raw| raw.parse::<f64>().ok())
        .filter(|n| n.is_finite() && *n > 0.0)
        .map_or(1.0, |n| n / EMU_PER_PT);
    let text_align =
        match first_tag(body, "jc").and_then(|tag| find_attr(split_block(tag).0, "w:val")) {
            Some("center") => "center",
            Some("right" | "end") => "right",
            _ => "left",
        };
    let body_props = first_tag(body, "bodyPr").map_or("", |tag| split_block(tag).0);
    let vertical = matches!(
        find_attr(body_props, "vert"),
        Some("eaVert" | "vert" | "wordArtVert")
    );
    let gradient = first_tag(props, "gradFill").and_then(|tag| {
        parse_gradient_fill(
            tag,
            GRADIENT_THEME.get_or_init(PptxThemeColors::with_defaults),
        )
    });
    DocxShapeStyle {
        text_align,
        vertical,
        stroke_width,
        gradient,
    }
}

#[derive(Default)]
pub(super) struct ShapeColors {
    pub fill: Option<String>,
    pub stroke: Option<String>,
    pub text: Option<String>,
}

fn paint(
    xml: &str,
    theme: &PptxThemeColors,
    fallback: impl FnOnce() -> Option<String>,
) -> Option<String> {
    first_tag(xml, "solidFill")
        .and_then(|tag| resolve_drawing_color(tag, theme))
        .or_else(|| {
            if first_tag(xml, "noFill").is_some() {
                None
            } else {
                fallback()
            }
        })
}

pub(super) fn shape_colors(
    props: &str,
    body: &str,
    theme: Option<&PptxThemeColors>,
) -> ShapeColors {
    let theme = match theme {
        Some(theme) => theme,
        None => office_theme(),
    };
    let line = first_tag(props, "ln");
    let area = line.map(|line| props.replacen(line, "", 1));
    let area = area.as_deref().unwrap_or(props);
    let style = first_tag(body, "style").map_or("", |tag| split_block(tag).1);
    let reference = |name| {
        let (attrs, body) = split_block(first_tag(style, name)?);
        (find_attr(attrs, "idx") != Some("0"))
            .then(|| resolve_drawing_color(body, theme))
            .flatten()
    };
    let gradient = ["gradFill", "blipFill", "pattFill"]
        .iter()
        .any(|tag| first_tag(props, tag).is_some());
    ShapeColors {
        fill: paint(area, theme, || {
            (!gradient).then(|| reference("fillRef")).flatten()
        }),
        stroke: paint(line.map_or("", |tag| split_block(tag).1), theme, || {
            reference("lnRef")
        }),
        text: first_tag(style, "fontRef").and_then(|tag| resolve_drawing_color(tag, theme)),
    }
}

pub(super) fn own_shape_properties(xml: &str) -> std::borrow::Cow<'_, str> {
    let mut props = std::borrow::Cow::Borrowed(xml);
    for extension in find_tag_blocks(xml, "extLst") {
        props = std::borrow::Cow::Owned(props.replacen(extension, "", 1));
    }
    props
}
