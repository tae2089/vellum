//! `p:cxnSp`, and `p:sp` shapes whose preset is a line (#668, #1025).

use crate::pptx::paint_types::{PptxAdjustments, PptxLineEndSize};
use crate::pptx::shapes::effects::style_refs;
use crate::pptx::shapes::paint::{dash_style, line_width, shape_props, solid_color};
use crate::pptx::text::xml::{attr, body, child, children};
use crate::pptx::theme::{PptxThemeColors, parse_gradient_fill};
use crate::pptx::types::PptxConnector;

/// Every `val` guide of a connector's geometry.
fn guides(preset: &str) -> Option<PptxAdjustments> {
    let mut out = PptxAdjustments::new();
    for (name, guide) in children(body(child(body(preset), "avLst")?)) {
        let value = attr(guide, "fmla")
            .and_then(|f| f.trim().strip_prefix("val ")?.trim().parse::<f64>().ok())
            .filter(|v| v.is_finite());
        if let (Some(key), Some(value)) = (attr(guide, "name"), value)
            && name == "gd"
        {
            out.insert(key, value / 100_000.0);
        }
    }
    (!out.is_empty()).then_some(out)
}

fn line_end(ln: &str, tag: &str) -> (Option<String>, Option<PptxLineEndSize>) {
    let Some(end) = child(ln, tag) else {
        return (None, None);
    };
    let Some(kind) = attr(end, "type").filter(|t| t != "none") else {
        return (None, None);
    };
    let size = |name| attr(end, name).filter(|v| matches!(v.as_str(), "sm" | "med" | "lg"));
    let (width, length) = (size("w"), size("len"));
    let sized = width.is_some() || length.is_some();
    (
        Some(kind),
        sized.then_some(PptxLineEndSize { width, length }),
    )
}

/// An open line with its arrow ends; position and turn are the caller's.
pub(super) fn parse_connector(shape: &str, theme: &PptxThemeColors) -> PptxConnector {
    let props = shape_props(shape);
    let preset = child(props, "prstGeom");
    let ln = child(props, "ln");
    let inner = ln.map_or("", body);
    let gradient = child(inner, "gradFill").and_then(|g| parse_gradient_fill(g, theme));
    let color = ln
        .and_then(|_| solid_color(inner, theme))
        .or_else(|| gradient.as_ref()?.stops.first().map(|s| s.color.clone()))
        .or_else(|| style_refs(shape, theme).stroke_color)
        .or_else(|| theme.get("accent1").map(str::to_string))
        .unwrap_or_else(|| "#1e293b".to_string());
    let width = ln.map_or(0.0, line_width);
    let (head_end, head_end_size) = line_end(inner, "headEnd");
    let (tail_end, tail_end_size) = line_end(inner, "tailEnd");
    PptxConnector {
        connector_type: preset.and_then(|p| attr(p, "prst")),
        adjustments: preset.and_then(guides),
        stroke_color: Some(color),
        stroke_width: Some(if width > 0.0 { width.max(0.75) } else { 1.5 }),
        stroke_gradient: gradient,
        dash_style: ln.and_then(|ln| dash_style(ln, false)),
        head_end,
        head_end_size,
        tail_end,
        tail_end_size,
        ..PptxConnector::default()
    }
}
