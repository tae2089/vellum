use std::collections::HashMap;

use crate::pptx::table_types::{
    PptxTable, PptxTableBackgroundImage, PptxTableBorderSide, PptxTableBorders, PptxTableCell,
    PptxTableDash,
};
use crate::pptx::text::xml::{attrs, body, child, children};
use crate::pptx::theme::{
    PptxThemeColors, parse_gradient_fill, parse_pattern_fill, resolve_drawing_color,
};
use crate::pptx::types::PptxGradientFill;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::find_attr;

#[derive(Clone)]
pub(super) enum CellFill {
    None,
    Color(String),
    Gradient(PptxGradientFill),
    Picture(String),
}

fn fill_element(xml: &str, background: bool) -> Option<(&str, &str)> {
    children(xml).into_iter().find(|(name, _)| {
        matches!(*name, "noFill" | "solidFill" | "gradFill" | "blipFill")
            || (background && matches!(*name, "pattFill" | "grpFill"))
    })
}

fn picture_id(block: &str) -> Option<&str> {
    find_attr(attrs(child(body(block), "blip")?), "r:embed")
}

fn picture(block: &str, rels: &HashMap<String, SheetRel>) -> Option<String> {
    rels.get(picture_id(block)?)
        .filter(|rel| !rel.is_external)
        .map(|rel| rel.target.clone())
}

pub(super) fn cell_fill(
    xml: &str,
    theme: &PptxThemeColors,
    rels: &HashMap<String, SheetRel>,
) -> Option<CellFill> {
    let (name, block) = fill_element(xml, false)?;
    match name {
        "noFill" => Some(CellFill::None),
        "solidFill" => resolve_drawing_color(body(block), theme).map(CellFill::Color),
        "gradFill" => parse_gradient_fill(block, theme).map(CellFill::Gradient),
        "blipFill" => picture(block, rels).map(CellFill::Picture),
        _ => None,
    }
}

impl CellFill {
    pub(super) fn apply(self, cell: &mut PptxTableCell) {
        match self {
            Self::None => cell.no_fill = Some(true),
            Self::Color(color) => cell.fill_color = Some(color),
            Self::Gradient(fill) => cell.fill_gradient = Some(fill),
            Self::Picture(path) => cell.fill_image_path = Some(path),
        }
    }
}

fn ratio(value: &str) -> Option<f64> {
    let (raw, unit) = value
        .strip_suffix('%')
        .map_or((value, 100_000.0), |s| (s, 100.0));
    let n = raw.parse::<f64>().ok()?;
    (n.is_finite() && n >= 0.0).then_some(n / unit)
}

fn dash_style(xml: &str) -> Option<PptxTableDash> {
    if let Some(block) = child(xml, "prstDash") {
        return find_attr(attrs(block), "val")
            .filter(|s| !s.is_empty())
            .map(|s| PptxTableDash::Preset(s.to_string()));
    }
    let mut pairs = Vec::new();
    let custom = body(child(xml, "custDash")?);
    for (_, block) in children(custom)
        .into_iter()
        .filter(|(name, _)| *name == "ds")
    {
        pairs.push(ratio(find_attr(attrs(block), "d")?)?);
        pairs.push(ratio(find_attr(attrs(block), "sp")?)?);
    }
    pairs
        .iter()
        .any(|n| *n > 0.0)
        .then_some(PptxTableDash::Custom(pairs))
}

#[allow(clippy::option_option)]
pub(super) fn border(
    xml: &str,
    tag: &str,
    theme: &PptxThemeColors,
) -> Option<Option<PptxTableBorderSide>> {
    let block = child(xml, tag)?;
    let inner = body(block);
    if child(inner, "noFill").is_some() {
        return Some(None);
    }
    let width = crate::pptx::shapes_geom::parse_emu_pt(attrs(block), "w").unwrap_or_default();
    let color = child(inner, "solidFill").and_then(|s| resolve_drawing_color(body(s), theme));
    let dash_style = dash_style(inner);
    if color.is_none() && width <= 0.0 && dash_style.is_none() {
        return None;
    }
    Some(Some(PptxTableBorderSide {
        color: color.unwrap_or_else(|| "#cbd5e1".into()),
        width: if width > 0.0 { width.max(0.5) } else { 0.75 },
        dash_style,
    }))
}

pub(super) fn direct_cell_paint(
    cell: &mut PptxTableCell,
    xml: &str,
    theme: &PptxThemeColors,
    rels: &HashMap<String, SheetRel>,
) {
    if let Some(fill) = cell_fill(xml, theme, rels) {
        fill.apply(cell);
    }
    let borders = PptxTableBorders {
        left: border(xml, "lnL", theme),
        right: border(xml, "lnR", theme),
        top: border(xml, "lnT", theme),
        bottom: border(xml, "lnB", theme),
        diagonal_down: border(xml, "lnTlToBr", theme),
        diagonal_up: border(xml, "lnBlToTr", theme),
    };
    if let Some(side) = [&borders.left, &borders.right, &borders.top, &borders.bottom]
        .into_iter()
        .find_map(|side| side.as_ref().and_then(Option::as_ref))
    {
        cell.border_color = Some(side.color.clone());
        cell.border_width = Some(side.width);
    }
    if borders != PptxTableBorders::default() {
        cell.borders = Some(borders);
    }
}

pub(super) fn apply_background(
    table: &mut PptxTable,
    properties: &str,
    style: Option<&str>,
    theme: &PptxThemeColors,
    direct_rels: &HashMap<String, SheetRel>,
    style_images: Option<&HashMap<String, String>>,
) {
    let direct = fill_element(properties, true);
    let inherited = style
        .and_then(|xml| child(xml, "tblBg"))
        .and_then(|bg| child(body(bg), "fill"))
        .and_then(|fill| fill_element(body(fill), true));
    let Some((name, block)) = direct.or(inherited) else {
        return;
    };
    match name {
        "solidFill" => table.background_color = resolve_drawing_color(body(block), theme),
        "gradFill" => table.background_gradient = parse_gradient_fill(block, theme),
        "pattFill" => {
            table.background_pattern = parse_pattern_fill(block, theme).map(|(_, pattern)| pattern);
        }
        "blipFill" => {
            let path = if direct.is_some() || style_images.is_none() {
                picture(block, direct_rels)
            } else {
                picture_id(block)
                    .and_then(|id| style_images?.get(id))
                    .cloned()
            };
            table.background_image = path.map(|path| PptxTableBackgroundImage { path });
        }
        _ => (),
    }
}
