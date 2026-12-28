//! Font/fill/border element handlers for `xl/styles.xml` (#3872, #3873).

use crate::xlsx::colors::resolve_color_attrs;
use crate::xlsx::styles_parts::{
    FillBuilder, FillEntry, FontEntry, get_border_side_mut, is_enabled_flag, parse_underline_attr,
    set_border_side,
};
use crate::xlsx::types::{XlsxBorderSide, XlsxCellBorders, XlsxGradientBox, XlsxGradientStop};
use crate::xml_stream::{decode_entities_bounded, find_attr};

#[allow(clippy::too_many_arguments)]
pub(crate) fn handle_font_start(
    fonts: &mut Vec<FontEntry>,
    cur_font: &mut Option<FontEntry>,
    ln: &str,
    attrs: &str,
    self_closing: bool,
    theme_slots: &[String],
    indexed_colors: &[String],
    entity_budget: &mut usize,
) {
    if ln == "font" {
        if self_closing {
            fonts.push(FontEntry::default());
        } else {
            *cur_font = Some(FontEntry::default());
        }
        return;
    }
    let Some(f) = cur_font.as_mut() else {
        return;
    };
    match ln {
        "b" => f.bold = is_enabled_flag(attrs),
        "i" => f.italic = is_enabled_flag(attrs),
        "u" => f.underline = parse_underline_attr(attrs),
        "strike" => f.strike = is_enabled_flag(attrs),
        "sz" => {
            if let Some(v) = find_attr(attrs, "val").and_then(|s| s.parse::<f64>().ok())
                && v.is_finite()
                && v > 0.0
            {
                f.font_size = Some(v);
            }
        }
        "name" => {
            if let Some(v) = find_attr(attrs, "val") {
                f.font_name = Some(std::sync::Arc::from(
                    decode_entities_bounded(v, entity_budget).unwrap_or_else(|_| v.to_string()),
                ));
            }
        }
        "color" => {
            f.color = resolve_color_attrs(attrs, theme_slots, indexed_colors);
        }
        "vertAlign" => {
            if let Some(v) = find_attr(attrs, "val") {
                let lc = v.to_ascii_lowercase();
                if lc == "superscript" || lc == "subscript" {
                    f.font_vert_align = Some(lc);
                }
            }
        }
        _ => {}
    }
}

/// A fraction attribute between 0 and 1; anything unreadable counts as 0.
fn unit_attr(attrs: &str, name: &str) -> f64 {
    find_attr(attrs, name)
        .and_then(|raw| raw.trim().parse::<f64>().ok())
        .filter(|v| v.is_finite())
        .map_or(0.0, |v| v.clamp(0.0, 1.0))
}

pub(crate) fn read_gradient_box(attrs: &str) -> XlsxGradientBox {
    XlsxGradientBox {
        left: unit_attr(attrs, "left"),
        right: unit_attr(attrs, "right"),
        top: unit_attr(attrs, "top"),
        bottom: unit_attr(attrs, "bottom"),
    }
}

pub(crate) fn handle_fill_start(
    fills: &mut Vec<FillEntry>,
    cur_fill: &mut Option<FillBuilder>,
    ln: &str,
    attrs: &str,
    self_closing: bool,
    theme_slots: &[String],
    indexed_colors: &[String],
) {
    if ln == "fill" {
        if self_closing {
            fills.push(FillEntry::default());
        } else {
            *cur_fill = Some(FillBuilder::default());
        }
        return;
    }
    let Some(fl) = cur_fill.as_mut() else {
        return;
    };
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
            fl.bg = resolve_color_attrs(attrs, theme_slots, indexed_colors);
        }
        "gradientFill" => {
            fl.grad_degree = find_attr(attrs, "degree")
                .and_then(|s| s.parse::<f64>().ok())
                .filter(|v| v.is_finite())
                .or(Some(0.0));
            fl.grad_path =
                (find_attr(attrs, "type") == Some("path")).then(|| read_gradient_box(attrs));
        }
        "stop" => {
            fl.cur_stop_pos = Some(unit_attr(attrs, "position"));
        }
        "color" => {
            if let (Some(pos), Some(color)) = (
                fl.cur_stop_pos,
                resolve_color_attrs(attrs, theme_slots, indexed_colors),
            ) {
                fl.grad_stops.push(XlsxGradientStop {
                    position: pos,
                    color,
                });
            }
        }
        _ => {}
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn handle_border_start(
    borders: &mut Vec<Option<XlsxCellBorders>>,
    cur_border: &mut Option<XlsxCellBorders>,
    cur_border_side: &mut Option<&'static str>,
    ln: &str,
    attrs: &str,
    self_closing: bool,
    theme_slots: &[String],
    indexed_colors: &[String],
) {
    if ln == "border" {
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
        if self_closing {
            borders.push(None);
        } else {
            *cur_border = Some(b);
        }
        return;
    }
    let Some(b) = cur_border.as_mut() else {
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
            if !self_closing {
                *cur_border_side = Some(side_name);
            }
        }
    } else if ln == "color"
        && let (Some(side_name), Some(color)) = (
            *cur_border_side,
            resolve_color_attrs(attrs, theme_slots, indexed_colors),
        )
        && let Some(side) = get_border_side_mut(b, side_name)
    {
        side.color = Some(color);
    }
}
