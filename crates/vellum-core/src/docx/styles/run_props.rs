//! Run properties of styles and runs, and the style they give a run (#2571, #2600, #2769).

use crate::docx::run_effects::{
    parse_east_asian_layout, parse_emphasis_mark, parse_highlight, parse_num_attr_scaled,
    parse_shading_fill_and_pattern, parse_text_border, parse_underline_extra,
};
use crate::docx::style_props::DocxTextColor;
use crate::docx::styles::text_paint::parse_text_paint;
use crate::docx::styles::{
    DocxStyleDef, ParsedStyles, normalize_hex, parse_toggle, resolve_style, strip_prop_changes,
    w_attr,
};
use crate::docx::types::{
    DEFAULT_DOCX_TEXT_COLOR as DEFAULT_COLOR, DocxRunColorSource, DocxRunStyle,
};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;

const DEFAULT_FONT: &str = "sans-serif";

fn attrs<'a>(xml: &'a str, tag: &str) -> &'a str {
    find_tag_blocks(xml, tag)
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).0)
}

fn half_points(xml: &str, tag: &str) -> Option<f64> {
    parse_num_attr_scaled(xml, tag, 2.0).filter(|v| *v > 0.0)
}

pub(crate) fn parse_rpr_style(rpr_body_raw: &str) -> DocxStyleDef {
    let rpr_cow = strip_prop_changes(rpr_body_raw);
    let rpr = rpr_cow.as_ref();
    let toggle = |tag: &str| parse_toggle(rpr, tag);
    let (underline, underline_style, underline_color) = parse_underline_extra(rpr);
    let (shading, shading_pattern) = parse_shading_fill_and_pattern(rpr);
    let fonts = attrs(rpr, "rFonts");
    let font = |slot: &str| {
        w_attr(fonts, slot)
            .filter(|name| !name.is_empty())
            .map(str::to_string)
    };
    let paint = parse_text_paint(rpr);
    let color = w_attr(attrs(rpr, "color"), "val");
    let complex = match (toggle("rtl"), toggle("cs")) {
        (Some(true), _) | (_, Some(true)) => Some(true),
        (rtl, cs) => rtl.or(cs),
    };
    DocxStyleDef {
        bold: toggle("b"),
        italic: toggle("i"),
        underline,
        underline_style,
        underline_color,
        strike: toggle("strike"),
        double_strike: toggle("dstrike"),
        emphasis_mark: parse_emphasis_mark(rpr),
        outline: toggle("outline"),
        emboss: toggle("emboss"),
        imprint: toggle("imprint"),
        shadow: toggle("shadow"),
        vanish: toggle("vanish"),
        // `baseline` is kept as an empty value: it replaces a style's superscript.
        vert_align: w_attr(attrs(rpr, "vertAlign"), "val").and_then(|raw| {
            let value = raw.to_ascii_lowercase();
            match value.as_str() {
                "superscript" | "subscript" => Some(value),
                "baseline" => Some(String::new()),
                _ => None,
            }
        }),
        caps: toggle("caps"),
        small_caps: toggle("smallCaps"),
        // Zero, 100% and "none" are kept: they reset what a style set (#2769).
        char_spacing_pt: parse_num_attr_scaled(rpr, "spacing", 20.0),
        char_scale_pct: parse_num_attr_scaled(rpr, "w", 1.0).filter(|v| *v > 0.0),
        position_pt: parse_num_attr_scaled(rpr, "position", 2.0),
        kern_from_pt: parse_num_attr_scaled(rpr, "kern", 2.0),
        font_size: half_points(rpr, "sz"),
        // "auto" is a setting of its own: it replaces an inherited colour.
        color: match color {
            Some("auto") => Some(DocxTextColor::Automatic),
            other => other.and_then(normalize_hex).map(DocxTextColor::Rgb),
        },
        font_family: font("ascii").or_else(|| font("hAnsi")),
        h_ansi_font: font("hAnsi"),
        east_asia_font: font("eastAsia"),
        highlight: parse_highlight(rpr),
        shading,
        shading_pattern,
        text_border: parse_text_border(rpr),
        east_asian_layout: parse_east_asian_layout(rpr),
        text_fill_color: paint.fill,
        text_gradient: paint.gradient,
        glow: paint.glow,
        complex_script: complex,
        font_size_cs: half_points(rpr, "szCs"),
        font_family_cs: font("cs"),
        bold_cs: toggle("bCs"),
        italic_cs: toggle("iCs"),
        ..Default::default()
    }
}

/// Lays the run's character style over the paragraph's. Toggles both of them set cancel out
/// (#2571); what both merely take from the document defaults does not (#3440).
pub(crate) fn merge_char_style(def: &mut DocxStyleDef, rpr: &str, styles: &ParsedStyles) {
    let Some(id) = w_attr(attrs(rpr, "rStyle"), "val").filter(|id| styles.styles.contains_key(*id))
    else {
        return;
    };
    let before = def.clone();
    let own = resolve_style(styles, Some(id));
    def.apply_rpr_over(&own);
    macro_rules! cancel {
        ($($f:ident),*) => {$(
            if styles.defaults.$f != Some(true) && before.$f == Some(true) && own.$f == Some(true) {
                def.$f = Some(false);
            }
        )*};
    }
    cancel!(
        vanish,
        bold_cs,
        italic_cs,
        bold,
        italic,
        caps,
        small_caps,
        strike,
        double_strike,
        emboss,
        imprint,
        outline,
        shadow
    );
}

/// `w:fitText` in points; only the run itself can state it.
pub(crate) fn fit_width(rpr: &str) -> Option<f64> {
    parse_num_attr_scaled(rpr, "fitText", 20.0).filter(|v| *v > 0.0 && *v <= 1584.0)
}

/// The style of a run whose properties are all merged into `def`.
pub(crate) fn run_style(def: &DocxStyleDef) -> DocxRunStyle {
    let on = |flag: Option<bool>| flag.filter(|v| *v);
    let nonzero = |value: Option<f64>| value.filter(|v| *v != 0.0);
    let named = |value: &Option<String>| value.clone().filter(|v| !v.is_empty());
    // A complex-script run takes its size, weight and slant from `szCs`, `bCs` and `iCs`.
    let complex = def.complex_script == Some(true);
    let (size, bold, italic) = if complex {
        (def.font_size_cs, def.bold_cs, def.italic_cs)
    } else {
        (def.font_size, def.bold, def.italic)
    };
    let font = def
        .font_family_cs
        .clone()
        .filter(|_| complex)
        .or_else(|| def.font_family.clone());
    let fill = def.text_fill_color.clone();
    let defined_color = match &def.color {
        Some(DocxTextColor::Rgb(color)) => Some(color.as_str()),
        _ => None,
    };
    let explicit_color = fill
        .as_deref()
        .and_then(|color| color.get(..7))
        .or(defined_color);
    let color = explicit_color.unwrap_or(DEFAULT_COLOR);
    DocxRunStyle {
        bold: bold.unwrap_or(false),
        italic: italic.unwrap_or(false),
        underline: def.underline.unwrap_or(false),
        strike: def.strike.unwrap_or(false),
        double_strike: on(def.double_strike),
        underline_style: named(&def.underline_style),
        underline_color: named(&def.underline_color),
        emphasis_mark: named(&def.emphasis_mark),
        outline: on(def.outline),
        emboss: on(def.emboss),
        imprint: on(def.imprint),
        shadow: on(def.shadow),
        kern_from_pt: def.kern_from_pt,
        char_spacing_pt: nonzero(def.char_spacing_pt),
        #[allow(clippy::float_cmp)]
        char_scale_pct: nonzero(def.char_scale_pct).filter(|v| *v != 100.0),
        position_pt: nonzero(def.position_pt),
        font_size: size.unwrap_or(10.0),
        // Other readers of the colour take six digits; drawing uses the fill.
        color: color.to_string(),
        color_source: (color.eq_ignore_ascii_case(DEFAULT_COLOR)
            && (explicit_color.is_some() || def.text_gradient.is_some()))
        .then_some(DocxRunColorSource::Explicit),
        highlight: named(&def.highlight),
        font_family: font.unwrap_or_else(|| DEFAULT_FONT.to_string()),
        shading: named(&def.shading),
        shading_pattern: def.shading_pattern.clone(),
        text_border: def.text_border.clone().flatten(),
        east_asian_layout: def.east_asian_layout.clone(),
        vert_align: named(&def.vert_align),
        caps: on(def.caps),
        small_caps: on(def.small_caps),
        text_fill_color: fill,
        text_gradient: def.text_gradient.clone(),
        glow: def.glow.clone(),
        ..DocxRunStyle::default()
    }
}
