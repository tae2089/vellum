//! Theme style matrix references, outer shadows, glow and soft edges (#3739).

use crate::pptx::paint_types::PptxGlow;
use crate::pptx::text::xml::{attrs, body, child, children};
use crate::pptx::theme::{PptxThemeColors, resolve_drawing_color};
use crate::pptx::types::{PptxEdgeEffects, PptxShadow};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::find_attr;

/// An entry of the theme format scheme with its `phClr`.
pub(crate) struct Format {
    pub xml: String,
    pub theme: PptxThemeColors,
}

#[derive(Default)]
pub(crate) struct StyleRefs {
    pub fill_color: Option<String>,
    pub stroke_color: Option<String>,
    pub font_color: Option<String>,
    pub fill_format: Option<Format>,
    pub line_format: Option<Format>,
    pub shadow: Option<PptxShadow>,
}

fn first<'a>(xml: &'a str, name: &str) -> Option<&'a str> {
    find_tag_blocks(xml, name).into_iter().next()
}

/// Entry `index` of a list of the format scheme; `first_index` is the number of its first.
fn entry<'a>(scheme: &'a str, list: &str, index: usize, first_index: usize) -> Option<&'a str> {
    let entries = children(body(first(scheme, list)?));
    entries.get(index.checked_sub(first_index)?).map(|e| e.1)
}

/// The colour of the reference `tag` among the children of `style` (a `p:style`, a table
/// `tcStyle` or border) and the theme entry its `idx` names.
pub(crate) fn reference(
    style: &str,
    tag: &str,
    theme: &PptxThemeColors,
) -> (Option<String>, Option<Format>) {
    let Some(node) = child(style, tag) else {
        return (None, None);
    };
    let index = find_attr(attrs(node), "idx")
        .and_then(|v| v.parse::<usize>().ok())
        .filter(|i| *i > 0);
    let Some(index) = index else {
        return (None, None);
    };
    let color = resolve_drawing_color(body(node), theme);
    let (list, first_index) = match tag {
        "lnRef" => ("lnStyleLst", 1),
        "effectRef" => ("effectStyleLst", 1),
        _ if index >= 1001 => ("bgFillStyleLst", 1001),
        _ => ("fillStyleLst", 1),
    };
    let format = entry(&theme.format_scheme, list, index, first_index).map(|xml| {
        let mut themed = theme.clone();
        if let Some(color) = &color {
            themed.colors.insert("phclr".to_string(), color.clone());
        }
        Format {
            xml: xml.to_string(),
            theme: themed,
        }
    });
    (color, format)
}

pub(crate) fn style_refs(shape: &str, theme: &PptxThemeColors) -> StyleRefs {
    let Some(style) = child(shape, "style").map(body) else {
        return StyleRefs::default();
    };
    let (fill_color, fill_format) = reference(style, "fillRef", theme);
    let (stroke_color, line_format) = reference(style, "lnRef", theme);
    let shadow = reference(style, "effectRef", theme)
        .1
        .and_then(|effect| outer_shadow(&effect.xml, &effect.theme));
    StyleRefs {
        fill_color,
        stroke_color,
        font_color: child(style, "fontRef").and_then(|r| resolve_drawing_color(body(r), theme)),
        fill_format,
        line_format,
        shadow,
    }
}

pub(crate) fn outer_shadow(xml: &str, theme: &PptxThemeColors) -> Option<PptxShadow> {
    let node = first(xml, "outerShdw")?;
    let color = resolve_drawing_color(body(node), theme)?;
    let number = |key| {
        find_attr(attrs(node), key)
            .and_then(|v| v.parse::<f64>().ok())
            .filter(|v| v.is_finite())
            .unwrap_or(0.0)
    };
    let distance = number("dist").max(0.0) / 12_700.0;
    let angle = number("dir") * std::f64::consts::PI / 10_800_000.0;
    Some(PptxShadow {
        color,
        offset_x: distance * angle.cos(),
        offset_y: distance * angle.sin(),
        blur: number("blurRad").max(0.0) / 12_700.0,
    })
}

/// Where the effects of a shape come from: an empty text stands for "none".
pub(crate) fn effect_source(shape: &str, theme: &PptxThemeColors) -> Option<Format> {
    let props = child(shape, "spPr").map_or("", body);
    let own = children(props)
        .into_iter()
        .find(|(name, _)| matches!(*name, "effectLst" | "effectDag"));
    if let Some((name, list)) = own {
        return Some(Format {
            xml: if name == "effectLst" {
                body(list).to_string()
            } else {
                String::new()
            },
            theme: theme.clone(),
        });
    }
    let style = child(shape, "style").map(body)?;
    child(style, "effectRef")?;
    Some(
        reference(style, "effectRef", theme)
            .1
            .unwrap_or_else(|| Format {
                xml: String::new(),
                theme: theme.clone(),
            }),
    )
}

pub(crate) fn edge_effects(source: &Format) -> Option<PptxEdgeEffects> {
    let list = first(&source.xml, "effectLst").map_or(source.xml.as_str(), body);
    let radius = |node: &str| {
        find_attr(attrs(node), "rad")
            .filter(|v| v.bytes().all(|b| b.is_ascii_digit() || b == b'+'))
            .and_then(|v| v.parse::<f64>().ok())
            .map_or(0.0, |v| v / 12_700.0)
    };
    let glow = child(list, "glow").and_then(|node| {
        let color = resolve_drawing_color(body(node), &source.theme)?;
        Some(PptxGlow {
            color,
            radius: radius(node),
        })
        .filter(|g| g.radius > 0.0)
    });
    let soft_edge = child(list, "softEdge").map(radius).filter(|r| *r > 0.0);
    (glow.is_some() || soft_edge.is_some()).then_some(PptxEdgeEffects { glow, soft_edge })
}
