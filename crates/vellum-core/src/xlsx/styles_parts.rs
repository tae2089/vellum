//! Style model types and attribute helpers for `xl/styles.xml` (#3872).

use std::collections::HashMap;

use crate::xlsx::colors::resolve_pattern_fill_color;
use crate::xlsx::types::{
    XlsxBandStyle, XlsxBorderSide, XlsxCellBorders, XlsxGradientBox, XlsxGradientFill,
    XlsxGradientStop, XlsxPatternFill, XlsxUnderline,
};
use crate::xlsx::types_extra::{XlsxDxfStyle, XlsxTableStyleCatalog};
use crate::xml_stream::find_attr;

#[derive(Debug, Clone, Default)]
pub struct FontEntry {
    pub bold: bool,
    pub italic: bool,
    pub underline: Option<XlsxUnderline>,
    pub strike: bool,
    pub font_name: Option<std::sync::Arc<str>>,
    pub font_size: Option<f64>,
    pub color: Option<String>,
    pub font_vert_align: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct FillEntry {
    pub fill: Option<String>,
    pub gradient_fill: Option<XlsxGradientFill>,
    pub pattern_fill: Option<XlsxPatternFill>,
}

#[derive(Debug, Clone, Default)]
#[allow(clippy::struct_excessive_bools)]
pub struct XlsxStyleInfo {
    pub bold: bool,
    pub italic: bool,
    pub underline: Option<XlsxUnderline>,
    pub strike: bool,
    pub wrap_text: bool,
    pub fill: Option<String>,
    pub gradient_fill: Option<XlsxGradientFill>,
    pub pattern_fill: Option<XlsxPatternFill>,
    pub color: Option<String>,
    pub font_size: Option<f64>,
    pub font_name: Option<std::sync::Arc<str>>,
    pub align: Option<String>,
    pub special_align: Option<String>,
    pub vert_align: Option<String>,
    pub vert_spread: Option<String>,
    pub reading_rtl: bool,
    pub text_rotation: Option<i32>,
    pub indent: Option<i32>,
    pub shrink_to_fit: bool,
    pub font_vert_align: Option<String>,
    pub checkbox: bool,
    pub num_fmt_id: Option<u32>,
    pub borders: Option<XlsxCellBorders>,
}

impl XlsxStyleInfo {
    #[must_use]
    pub fn to_band_style(&self) -> Option<XlsxBandStyle> {
        if self.fill.is_none() && self.gradient_fill.is_none() && self.borders.is_none() {
            return None;
        }
        Some(XlsxBandStyle {
            fill: self.fill.clone(),
            gradient_fill: self.gradient_fill.clone(),
            pattern_fill: self.pattern_fill.clone(),
            borders: self.borders.clone(),
        })
    }
}

#[derive(Debug, Clone, Default)]
pub struct ParsedStyles {
    pub xfs: Vec<XlsxStyleInfo>,
    pub custom_formats: HashMap<u32, String>,
    /// Codes beyond the length and digit caps, which cells ignore (#1388).
    pub rejected_num_fmts: usize,
    pub theme_slots: Vec<String>,
    pub indexed_colors: Vec<String>,
    pub dxfs: Vec<XlsxDxfStyle>,
    pub table_styles: Option<XlsxTableStyleCatalog>,
    pub locale: Option<String>,
}

#[derive(Debug, Default)]
pub(crate) struct FillBuilder {
    pub pat_type: Option<String>,
    pub has_fg: bool,
    pub has_bg: bool,
    pub fg: Option<String>,
    pub bg: Option<String>,
    pub grad_degree: Option<f64>,
    pub grad_path: Option<XlsxGradientBox>,
    pub grad_stops: Vec<XlsxGradientStop>,
    pub cur_stop_pos: Option<f64>,
}

impl FillBuilder {
    pub(crate) fn finish(self) -> FillEntry {
        if let Some(pat_type) = self.pat_type {
            let solid = pat_type.is_empty() || pat_type == "none" || pat_type == "solid";
            let reserved = pat_type == "gray125" && !self.has_fg && !self.has_bg;
            if solid || reserved {
                return FillEntry {
                    fill: resolve_pattern_fill_color(
                        &pat_type,
                        self.fg.as_deref(),
                        self.bg.as_deref(),
                    ),
                    ..Default::default()
                };
            }
            let fg = self.fg.unwrap_or_else(|| "#000000".to_string());
            let bg = self.bg.unwrap_or_else(|| "#ffffff".to_string());
            let fill = resolve_pattern_fill_color(&pat_type, Some(&fg), Some(&bg));
            return FillEntry {
                fill,
                pattern_fill: Some(XlsxPatternFill {
                    pattern_type: pat_type,
                    fg,
                    bg,
                }),
                gradient_fill: None,
            };
        }
        let mut stops = self.grad_stops;
        stops.sort_by(|a, b| a.position.total_cmp(&b.position));
        if let Some(first) = stops.first() {
            return FillEntry {
                fill: Some(first.color.clone()),
                gradient_fill: (stops.len() >= 2).then(|| XlsxGradientFill {
                    degree: self.grad_degree.unwrap_or(0.0),
                    path: self.grad_path,
                    stops,
                }),
                pattern_fill: None,
            };
        }
        FillEntry::default()
    }
}

pub(crate) fn is_enabled_flag(attrs: &str) -> bool {
    !matches!(
        find_attr(attrs, "val")
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("0" | "false" | "none")
    )
}

pub fn parse_underline_attr(attrs: &str) -> Option<XlsxUnderline> {
    match find_attr(attrs, "val")
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("none" | "0" | "false") => None,
        Some("double") => Some(XlsxUnderline::Named("double".to_string())),
        Some("doubleaccounting") => Some(XlsxUnderline::Named("doubleAccounting".to_string())),
        _ => Some(XlsxUnderline::Bool(true)),
    }
}

pub(crate) fn set_border_side(b: &mut XlsxCellBorders, side_name: &str, side: XlsxBorderSide) {
    match side_name {
        "top" => b.top = Some(side),
        "right" => b.right = Some(side),
        "bottom" => b.bottom = Some(side),
        "left" => b.left = Some(side),
        "diagonal" => b.diagonal = Some(side),
        "horizontal" => b.horizontal = Some(side),
        "vertical" => b.vertical = Some(side),
        _ => {}
    }
}

pub(crate) fn get_border_side_mut<'a>(
    b: &'a mut XlsxCellBorders,
    side_name: &str,
) -> Option<&'a mut XlsxBorderSide> {
    match side_name {
        "top" => b.top.as_mut(),
        "right" => b.right.as_mut(),
        "bottom" => b.bottom.as_mut(),
        "left" => b.left.as_mut(),
        "diagonal" => b.diagonal.as_mut(),
        "horizontal" => b.horizontal.as_mut(),
        "vertical" => b.vertical.as_mut(),
        _ => None,
    }
}

pub(crate) fn build_xf_from_attrs(
    attrs: &str,
    fonts: &[FontEntry],
    fills: &[FillEntry],
    borders: &[Option<XlsxCellBorders>],
) -> XlsxStyleInfo {
    let font_id = find_attr(attrs, "fontId")
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(0);
    let fill_id = find_attr(attrs, "fillId")
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(0);
    let border_id = find_attr(attrs, "borderId")
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(0);
    let num_fmt_id = find_attr(attrs, "numFmtId")
        .and_then(|s| s.parse::<u32>().ok())
        .filter(|&id| id > 0);
    let mut xf = XlsxStyleInfo {
        num_fmt_id,
        ..Default::default()
    };
    if let Some(f) = fonts.get(font_id) {
        xf.bold = f.bold;
        xf.italic = f.italic;
        xf.underline.clone_from(&f.underline);
        xf.strike = f.strike;
        xf.font_name.clone_from(&f.font_name);
        xf.font_size = f.font_size;
        xf.color.clone_from(&f.color);
        xf.font_vert_align.clone_from(&f.font_vert_align);
    }
    if let Some(fl) = fills.get(fill_id) {
        xf.fill.clone_from(&fl.fill);
        xf.gradient_fill.clone_from(&fl.gradient_fill);
        xf.pattern_fill.clone_from(&fl.pattern_fill);
    }
    if let Some(Some(b)) = borders.get(border_id) {
        xf.borders = Some(b.clone());
    }
    xf
}

fn apply_enabled(attrs: &str, name: &str) -> bool {
    matches!(
        find_attr(attrs, name)
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("1" | "true")
    )
}

/// Inherits base attributes from a `<cellStyleXfs>` entry into a `<cellXfs>` entry
/// when the corresponding `apply*` attribute is false/omitted (`ECMA-376 §18.8.45`).
pub(crate) fn inherit_style_xf(xf: &mut XlsxStyleInfo, base: &XlsxStyleInfo, attrs: &str) {
    if !apply_enabled(attrs, "applyNumberFormat") && xf.num_fmt_id.is_none() {
        xf.num_fmt_id = base.num_fmt_id;
    }
    if !apply_enabled(attrs, "applyFont") {
        xf.bold |= base.bold;
        xf.italic |= base.italic;
        xf.strike |= base.strike;
        xf.underline = xf.underline.clone().or_else(|| base.underline.clone());
        xf.font_name = xf.font_name.clone().or_else(|| base.font_name.clone());
        xf.font_size = xf.font_size.or(base.font_size);
        xf.color = xf.color.clone().or_else(|| base.color.clone());
        xf.font_vert_align = xf
            .font_vert_align
            .clone()
            .or_else(|| base.font_vert_align.clone());
    }
    if !apply_enabled(attrs, "applyFill") && xf.fill.is_none() && xf.gradient_fill.is_none() {
        xf.fill.clone_from(&base.fill);
        xf.gradient_fill.clone_from(&base.gradient_fill);
        xf.pattern_fill.clone_from(&base.pattern_fill);
    }
    if !apply_enabled(attrs, "applyBorder") && xf.borders.is_none() {
        xf.borders.clone_from(&base.borders);
    }
    if !apply_enabled(attrs, "applyAlignment") {
        xf.wrap_text |= base.wrap_text;
        xf.shrink_to_fit |= base.shrink_to_fit;
        xf.align = xf.align.clone().or_else(|| base.align.clone());
        xf.vert_align = xf.vert_align.clone().or_else(|| base.vert_align.clone());
    }
}

pub(crate) fn apply_xf_alignment(xf: &mut XlsxStyleInfo, attrs: &str) {
    if matches!(
        find_attr(attrs, "wrapText")
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("1" | "true")
    ) {
        xf.wrap_text = true;
    }
    if matches!(
        find_attr(attrs, "shrinkToFit")
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("1" | "true")
    ) {
        xf.shrink_to_fit = true;
    }
    if let Some(h) = find_attr(attrs, "horizontal").map(str::to_ascii_lowercase) {
        match h.as_str() {
            "left" => xf.align = Some("left".to_string()),
            "center" => xf.align = Some("center".to_string()),
            "right" => xf.align = Some("right".to_string()),
            "fill" => {
                xf.align = Some("left".to_string());
                xf.special_align = Some("fill".to_string());
            }
            "distributed" => {
                xf.align = Some("left".to_string());
                xf.special_align = Some("distributed".to_string());
            }
            "centercontinuous" => {
                xf.align = Some("center".to_string());
                xf.special_align = Some("centerContinuous".to_string());
            }
            "justify" => xf.special_align = Some("justify".to_string()),
            _ => {}
        }
    }
    if let Some(v) = find_attr(attrs, "vertical").map(str::to_ascii_lowercase) {
        match v.as_str() {
            "top" | "center" | "bottom" => xf.vert_align = Some(v),
            "justify" | "distributed" => xf.vert_spread = Some(v),
            _ => {}
        }
    }
    if find_attr(attrs, "readingOrder") == Some("2") {
        xf.reading_rtl = true;
    }
    if let Some(rot) = find_attr(attrs, "textRotation").and_then(|s| s.parse::<i32>().ok())
        && rot > 0
    {
        xf.text_rotation = Some(rot);
    }
    if let Some(ind) = find_attr(attrs, "indent").and_then(|s| s.parse::<i32>().ok())
        && ind > 0
    {
        xf.indent = Some(ind);
    }
}
