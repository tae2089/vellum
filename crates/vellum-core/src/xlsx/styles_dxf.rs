//! DXF differential formatting and custom `<tableStyles>` parser for `xl/styles.xml` (#3873).

use std::collections::{BTreeMap, HashMap};

use crate::xlsx::colors::resolve_color_attrs;
use crate::xlsx::numfmt_round::is_valid_numfmt_code;
use crate::xlsx::styles_parts::{
    FillBuilder, FontEntry, get_border_side_mut, is_enabled_flag, parse_underline_attr,
    set_border_side,
};
use crate::xlsx::types::{XlsxBorderSide, XlsxCellBorders, XlsxUnderline};
use crate::xlsx::types_extra::{
    XlsxDxfNumFmt, XlsxDxfStyle, XlsxTableStyle, XlsxTableStyleCatalog,
};
use crate::xml_stream::{decode_entities_bounded, find_attr};

const KNOWN_TABLE_ELEMENTS: &[&str] = &[
    "wholeTable",
    "firstColumnStripe",
    "secondColumnStripe",
    "firstRowStripe",
    "secondRowStripe",
    "lastColumn",
    "firstColumn",
    "headerRow",
    "totalRow",
    "firstHeaderCell",
    "lastHeaderCell",
    "firstTotalCell",
    "lastTotalCell",
    "firstSubtotalRow",
    "secondSubtotalRow",
    "thirdSubtotalRow",
    "firstSubtotalColumn",
    "secondSubtotalColumn",
    "thirdSubtotalColumn",
];

#[derive(Debug, Default)]
#[allow(clippy::struct_excessive_bools)]
pub struct DxfAcc {
    in_font: bool,
    in_fill: bool,
    in_border: bool,
    cur_border_side: Option<&'static str>,
    font: FontEntry,
    explicit_bold_off: bool,
    explicit_italic_off: bool,
    explicit_strike_off: bool,
    explicit_underline_off: bool,
    fill: Option<FillBuilder>,
    dxf_bg: Option<String>,
    border: Option<XlsxCellBorders>,
    num_fmt: Option<XlsxDxfNumFmt>,
}

fn opt_dxf_bool(on: bool, off: bool) -> Option<bool> {
    if on {
        Some(true)
    } else if off {
        Some(false)
    } else {
        None
    }
}

/// The number format of a differential style; an over-limit code leaves the cell's own (#1388).
fn read_num_fmt(
    attrs: &str,
    custom_formats: &HashMap<u32, String>,
    entity_budget: &mut usize,
) -> Option<XlsxDxfNumFmt> {
    let id = find_attr(attrs, "numFmtId")
        .map_or(Ok(164), str::parse)
        .ok()?;
    let code = match find_attr(attrs, "formatCode").filter(|code| !code.is_empty()) {
        Some(raw) => {
            Some(decode_entities_bounded(raw, entity_budget).unwrap_or_else(|_| raw.to_string()))
        }
        None => custom_formats.get(&id).cloned(),
    };
    code.as_deref()
        .is_none_or(is_valid_numfmt_code)
        .then_some(XlsxDxfNumFmt { id, code })
}

impl DxfAcc {
    #[allow(clippy::too_many_arguments)]
    pub fn handle_start(
        &mut self,
        ln: &str,
        attrs: &str,
        self_closing: bool,
        custom_formats: &HashMap<u32, String>,
        theme_slots: &[String],
        indexed_colors: &[String],
        entity_budget: &mut usize,
    ) {
        if self.in_font {
            self.handle_font_child(ln, attrs, theme_slots, indexed_colors);
            return;
        }
        if self.in_fill {
            self.handle_fill_child(ln, attrs, theme_slots, indexed_colors);
            return;
        }
        if self.in_border {
            self.handle_border_child(ln, attrs, self_closing, theme_slots, indexed_colors);
            return;
        }
        match ln {
            "font" if !self_closing => self.in_font = true,
            "fill" if !self_closing => {
                self.in_fill = true;
                self.fill = Some(FillBuilder::default());
            }
            "border" if !self_closing => {
                self.in_border = true;
                let mut b = XlsxCellBorders::default();
                if matches!(
                    find_attr(attrs, "diagonalUp")
                        .map(str::to_ascii_lowercase)
                        .as_deref(),
                    Some("1" | "true")
                ) {
                    b.diagonal_up = Some(true);
                }
                if matches!(
                    find_attr(attrs, "diagonalDown")
                        .map(str::to_ascii_lowercase)
                        .as_deref(),
                    Some("1" | "true")
                ) {
                    b.diagonal_down = Some(true);
                }
                self.border = Some(b);
            }
            "numFmt" => {
                self.num_fmt = read_num_fmt(attrs, custom_formats, entity_budget);
            }
            _ => {}
        }
    }

    fn handle_font_child(
        &mut self,
        ln: &str,
        attrs: &str,
        theme_slots: &[String],
        indexed_colors: &[String],
    ) {
        match ln {
            "b" => {
                if is_enabled_flag(attrs) {
                    self.font.bold = true;
                } else {
                    self.explicit_bold_off = true;
                }
            }
            "i" => {
                if is_enabled_flag(attrs) {
                    self.font.italic = true;
                } else {
                    self.explicit_italic_off = true;
                }
            }
            "strike" => {
                if is_enabled_flag(attrs) {
                    self.font.strike = true;
                } else {
                    self.explicit_strike_off = true;
                }
            }
            "u" => {
                if let Some(u) = parse_underline_attr(attrs) {
                    self.font.underline = Some(u);
                } else {
                    self.explicit_underline_off = true;
                }
            }
            "sz" => {
                if let Some(v) = find_attr(attrs, "val").and_then(|s| s.parse::<f64>().ok())
                    && v.is_finite()
                    && v > 0.0
                {
                    self.font.font_size = Some(v);
                }
            }
            "color" => {
                self.font.color = resolve_color_attrs(attrs, theme_slots, indexed_colors);
            }
            "vertAlign" => {
                if let Some(v) = find_attr(attrs, "val") {
                    let lo = v.to_ascii_lowercase();
                    if lo == "superscript" || lo == "subscript" {
                        self.font.font_vert_align = Some(lo);
                    }
                }
            }
            _ => {}
        }
    }

    fn handle_fill_child(
        &mut self,
        ln: &str,
        attrs: &str,
        theme_slots: &[String],
        indexed_colors: &[String],
    ) {
        if let Some(fl) = self.fill.as_mut() {
            match ln {
                "patternFill" => {
                    fl.pat_type = Some(
                        find_attr(attrs, "patternType")
                            .unwrap_or("")
                            .to_ascii_lowercase(),
                    );
                }
                "fgColor" => {
                    fl.has_fg = true;
                    fl.fg = resolve_color_attrs(attrs, theme_slots, indexed_colors);
                }
                "bgColor" => {
                    fl.has_bg = true;
                    let c = resolve_color_attrs(attrs, theme_slots, indexed_colors);
                    self.dxf_bg.clone_from(&c);
                    fl.bg = c;
                }
                _ => {}
            }
        }
    }

    fn handle_border_child(
        &mut self,
        ln: &str,
        attrs: &str,
        self_closing: bool,
        theme_slots: &[String],
        indexed_colors: &[String],
    ) {
        let Some(b) = self.border.as_mut() else {
            return;
        };
        if let Some(side_name) = match ln {
            "top" => Some("top"),
            "right" => Some("right"),
            "bottom" => Some("bottom"),
            "left" => Some("left"),
            "diagonal" => Some("diagonal"),
            "horizontal" => Some("horizontal"),
            "vertical" => Some("vertical"),
            _ => None,
        } {
            let style = find_attr(attrs, "style").unwrap_or("").to_ascii_lowercase();
            if !style.is_empty() && style != "none" {
                set_border_side(b, side_name, XlsxBorderSide { style, color: None });
                self.cur_border_side = (!self_closing).then_some(side_name);
            }
        } else if ln == "color"
            && let (Some(side_name), Some(c)) = (
                self.cur_border_side,
                resolve_color_attrs(attrs, theme_slots, indexed_colors),
            )
            && let Some(s) = get_border_side_mut(b, side_name)
        {
            s.color = Some(c);
        }
    }

    pub fn handle_end(&mut self, ln: &str) {
        if self.in_font && ln == "font" {
            self.in_font = false;
        } else if self.in_fill && ln == "fill" {
            self.in_fill = false;
        } else if self.in_border {
            if ln == "border" {
                self.in_border = false;
                self.cur_border_side = None;
            } else if matches!(
                ln,
                "top" | "right" | "bottom" | "left" | "diagonal" | "horizontal" | "vertical"
            ) {
                self.cur_border_side = None;
            }
        }
    }

    #[must_use]
    pub fn finish(self) -> XlsxDxfStyle {
        let parsed_fill = self.fill.and_then(|fl| fl.finish().fill);
        let fill = parsed_fill.or(self.dxf_bg);
        let underline = self.font.underline.or_else(|| {
            self.explicit_underline_off
                .then_some(XlsxUnderline::Bool(false))
        });
        let borders = self.border.filter(XlsxCellBorders::has_any_side);
        XlsxDxfStyle {
            fill,
            bold: opt_dxf_bool(self.font.bold, self.explicit_bold_off),
            italic: opt_dxf_bool(self.font.italic, self.explicit_italic_off),
            underline,
            strike: opt_dxf_bool(self.font.strike, self.explicit_strike_off),
            color: self.font.color,
            font_size: self.font.font_size,
            font_vert_align: self.font.font_vert_align,
            borders,
            num_fmt: self.num_fmt,
        }
    }
}

#[derive(Debug, Default)]
pub struct TableStylesAcc {
    pub default_name: Option<String>,
    pub default_pivot_name: Option<String>,
    pub custom: BTreeMap<String, XlsxTableStyle>,
    cur_name: Option<String>,
    cur_style: XlsxTableStyle,
}

impl TableStylesAcc {
    pub fn begin_root(&mut self, attrs: &str, entity_budget: &mut usize) {
        if let Some(d) = find_attr(attrs, "defaultTableStyle") {
            self.default_name =
                Some(decode_entities_bounded(d, entity_budget).unwrap_or_else(|_| d.to_string()));
        }
        if let Some(dp) = find_attr(attrs, "defaultPivotStyle") {
            self.default_pivot_name =
                Some(decode_entities_bounded(dp, entity_budget).unwrap_or_else(|_| dp.to_string()));
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn handle_start(
        &mut self,
        ln: &str,
        attrs: &str,
        self_closing: bool,
        dxfs: &[XlsxDxfStyle],
        entity_budget: &mut usize,
    ) {
        if ln == "tableStyle" {
            let name = find_attr(attrs, "name").map(|n| {
                decode_entities_bounded(n, entity_budget)
                    .unwrap_or_else(|_| n.to_string())
                    .to_ascii_lowercase()
            });
            if self_closing {
                if let Some(n) = name {
                    self.custom.insert(n, XlsxTableStyle::default());
                }
            } else {
                self.cur_name = name;
                self.cur_style = XlsxTableStyle::default();
            }
        } else if ln == "tableStyleElement" && self.cur_name.is_some() {
            let kind = find_attr(attrs, "type").unwrap_or("");
            if !KNOWN_TABLE_ELEMENTS.contains(&kind) {
                return;
            }
            if let Some(size) = find_attr(attrs, "size").and_then(|s| s.parse::<u32>().ok())
                && size > 1
            {
                self.cur_style.stripe_sizes.insert(kind.to_string(), size);
            }
            if let Some(dxf_id) = find_attr(attrs, "dxfId").and_then(|s| s.parse::<usize>().ok())
                && let Some(dxf) = dxfs.get(dxf_id)
            {
                self.cur_style
                    .elements
                    .insert(kind.to_string(), dxf.clone());
            }
        }
    }

    pub fn handle_end(&mut self, ln: &str) {
        if ln == "tableStyle"
            && let Some(name) = self.cur_name.take()
        {
            self.custom
                .insert(name, std::mem::take(&mut self.cur_style));
        }
    }

    #[must_use]
    pub fn into_catalog(self, normal_color: Option<String>) -> XlsxTableStyleCatalog {
        XlsxTableStyleCatalog {
            custom: self.custom,
            default_name: self.default_name,
            default_pivot_name: self.default_pivot_name,
            normal_color,
        }
    }
}
