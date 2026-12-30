//! PPTX rich text: paragraphs with their inherited styles and list markers (#3884).

use std::collections::HashMap;

use crate::pptx::bullets::{
    Bullet, PptxLevelStyle, UNRESOLVED_BLIP_WARNING, alignment, apply_levels, emu, parse_lst_style,
};
use crate::pptx::shapes::MasterTxStyles;
use crate::pptx::table_types::PptxRunOverride;
use crate::pptx::tables::table_run_overrides;
use crate::pptx::text::autonum::{Counters, UNSUPPORTED_WARNING, supported};
use crate::pptx::text::run::{RunContext, Runs, collect};
use crate::pptx::text::style::Spacing;
use crate::pptx::text::xml::{attr, attrs, body, child, children, flag};
pub(crate) use crate::pptx::text_props::parse_body_props;
pub(crate) use crate::pptx::text_props::parse_tab_stops;
use crate::pptx::theme::PptxThemeColors;
use crate::pptx::types::PptxParagraph;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::find_attr;

mod autonum;
mod omml;
pub mod placeholders;
pub(crate) mod run;
pub(crate) mod style;
pub(crate) mod xml;

#[derive(Default)]
struct Marker {
    text: Option<String>,
    image: Option<String>,
    warning: Option<String>,
}

fn picture_or_glyph(bullet: &Bullet) -> Marker {
    if bullet.picture {
        return Marker {
            text: Some("•".to_string()),
            image: bullet.image_path.clone(),
            warning: bullet
                .image_path
                .is_none()
                .then(|| UNRESOLVED_BLIP_WARNING.to_string()),
        };
    }
    Marker {
        text: bullet.glyph(),
        ..Marker::default()
    }
}

/// The marker of a paragraph with its `own` bullet over the `inherited` one.
fn marker(
    own: &Bullet,
    inherited: &Bullet,
    start: Option<i64>,
    level: usize,
    counters: &mut Counters,
) -> Marker {
    let mut merged = inherited.clone();
    merged.merge(own);
    let auto = if own.picture || own.character.is_some() || own.none {
        None
    } else {
        own.auto_num
            .clone()
            .or_else(|| inherited.auto_num.clone().filter(|_| !inherited.none))
    };
    if let Some(kind) = auto {
        return Marker {
            text: Some(counters.next(level, &kind, start)),
            warning: (!supported(&kind)).then(|| UNSUPPORTED_WARNING.to_string()),
            ..Marker::default()
        };
    }
    counters.reset_from(level);
    if own.none {
        Marker::default()
    } else if own.picture {
        picture_or_glyph(own)
    } else if own.character.is_some() || !inherited.none {
        picture_or_glyph(&merged)
    } else {
        Marker::default()
    }
}

struct Body<'a> {
    theme: &'a PptxThemeColors,
    rels: &'a HashMap<String, SheetRel>,
    scale: f64,
    slide_number: usize,
}

fn end_size(inner: &str) -> Option<f64> {
    let end = child(inner, "endParaRPr")?;
    find_attr(attrs(end), "sz")
        .and_then(|v| v.parse::<u32>().ok())
        .filter(|v| *v > 0)
        .map(|v| f64::from(v) / 100.0)
}

/// Spacing, margins and stops of a paragraph, its own over the inherited ones.
fn lay_out(out: &mut PptxParagraph, ppr: &str, level: u8, inherited: &PptxLevelStyle, size: f64) {
    let (header, inner) = (attrs(ppr), body(ppr));
    out.align = find_attr(header, "algn")
        .and_then(alignment)
        .or(inherited.align)
        .unwrap_or("left")
        .to_string();
    let margin = emu(header, "marL")
        .or(inherited.margin_left)
        .unwrap_or_else(|| f64::from(level) * 18.0);
    out.margin_left = (margin > 0.0).then_some(margin);
    out.rtl = flag(find_attr(header, "rtl")).filter(|r| *r);
    out.margin_right = emu(header, "marR")
        .or(inherited.margin_right)
        .filter(|m| *m > 0.0);
    out.font_align = attr(ppr, "fontAlgn")
        .or_else(|| inherited.font_align.clone())
        .filter(|a| !a.is_empty());
    let spacing = |name, from: Option<Spacing>| Spacing::read(inner, name).or(from);
    match spacing("lnSpc", inherited.line_spacing) {
        Some(Spacing::Fraction(fraction)) => out.line_spacing_pct = Some(fraction),
        Some(Spacing::Points(points)) => out.line_spacing_pts = Some(points),
        None => {}
    }
    out.space_before = spacing("spcBef", inherited.space_before).map(|s| s.points(size));
    out.space_after = spacing("spcAft", inherited.space_after).map(|s| s.points(size));
    out.tab_stops = parse_tab_stops(inner).or_else(|| inherited.tab_stops.clone());
    out.def_tab_sz = emu(header, "defTabSz")
        .or(inherited.def_tab_sz)
        .filter(|s| *s > 0.0);
}

/// One `a:p`, given its content.
fn paragraph(
    content: &str,
    mut inherited: PptxLevelStyle,
    level: u8,
    counters: &mut Counters,
    text_body: &Body<'_>,
) -> PptxParagraph {
    let ppr = child(content, "pPr").unwrap_or("<a:pPr/>");
    let own = Bullet::read(body(ppr), text_body.theme, text_body.rels);
    // NaN means "not written": the number then continues the list instead of restarting it.
    let start = child(body(ppr), "buAutoNum")
        .and_then(|a| attr(a, "startAt"))
        .and_then(|v| v.parse::<i64>().ok());
    let found = marker(&own, &inherited.bullet, start, usize::from(level), counters);
    let ctx = RunContext {
        theme: text_body.theme,
        rels: text_body.rels,
        inherited: &inherited,
        scale: text_body.scale,
        slide_number: text_body.slide_number,
    };
    let Runs {
        items: runs,
        last,
        warning,
    } = collect(content, &ctx);
    let inherited_size = inherited.font_size.unwrap_or(16.0);
    let size = runs
        .first()
        .map_or(inherited_size * text_body.scale, |r| r.font_size);
    let text: String = runs.iter().map(|r| r.text.as_str()).collect();
    let mut out = PptxParagraph {
        warning: warning.or(found.warning),
        ..PptxParagraph::default()
    };
    lay_out(&mut out, ppr, level, &inherited, size);
    if text.trim().is_empty() {
        out.font_size = end_size(content).unwrap_or(inherited_size);
        out.color = last.color;
        out.runs = Some(Vec::new());
        out.indent = None;
        out.font_align = out.font_align.take();
        return out;
    }
    out.indent = emu(attrs(ppr), "indent").or(inherited.indent);
    if found.text.is_some() || found.image.is_some() {
        inherited.bullet.merge(&own);
        let bullet = &inherited.bullet;
        out.bullet_color = bullet.color.clone().filter(|_| !bullet.color_tx);
        if !bullet.size_tx {
            out.bullet_font_size = bullet
                .size_pts
                .map(|p| p * text_body.scale)
                .or_else(|| bullet.size_pct.map(|p| size * p));
        }
    }
    out.list_marker = found.text;
    out.bullet_image_path = found.image;
    out.text = text;
    out.font_size = size;
    out.bold = runs
        .first()
        .map_or(inherited.bold.unwrap_or(false), |r| r.bold);
    out.color = runs.first().map_or(last.color, |r| r.color.clone());
    out.runs = Some(runs);
    out
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn parse_rich_paragraphs(
    sp_body: &str,
    theme: &PptxThemeColors,
    ph_type: Option<&str>,
    ph_idx: Option<&str>,
    tx_styles: &MasterTxStyles,
    font_ref_color: Option<&str>,
    rels: &HashMap<String, SheetRel>,
    slide_number: usize,
) -> Vec<PptxParagraph> {
    parse_paragraphs(
        sp_body,
        theme,
        ph_type,
        ph_idx,
        tx_styles,
        font_ref_color,
        rels,
        slide_number,
        None,
    )
}

pub(crate) fn parse_table_paragraphs(
    cell_body: &str,
    theme: &PptxThemeColors,
    rels: &HashMap<String, SheetRel>,
) -> (Vec<PptxParagraph>, Vec<Vec<PptxRunOverride>>) {
    let mut overrides = Vec::new();
    let paragraphs = parse_paragraphs(
        cell_body,
        theme,
        None,
        None,
        &MasterTxStyles::default(),
        None,
        rels,
        1,
        Some(&mut overrides),
    );
    (paragraphs, overrides)
}

// Keep the rich paragraph walk shared by shape and table text in the WASM build.
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn parse_paragraphs(
    sp_body: &str,
    theme: &PptxThemeColors,
    ph_type: Option<&str>,
    ph_idx: Option<&str>,
    tx_styles: &MasterTxStyles,
    font_ref_color: Option<&str>,
    rels: &HashMap<String, SheetRel>,
    slide_number: usize,
    mut table_overrides: Option<&mut Vec<Vec<PptxRunOverride>>>,
) -> Vec<PptxParagraph> {
    let Some(tx_body) = find_tag_blocks(sp_body, "txBody").into_iter().next() else {
        return Vec::new();
    };
    let inner = body(tx_body);
    let shape_levels = child(inner, "lstStyle")
        .map_or_else(HashMap::new, |ls| parse_lst_style(body(ls), theme, rels));
    let is_title = matches!(ph_type, Some("title" | "ctrtitle"));
    let is_body = matches!(ph_type, Some("body" | "subtitle")) || ph_idx.is_some();
    let master = if is_title {
        &tx_styles.title_levels
    } else if is_body {
        &tx_styles.body_levels
    } else {
        &tx_styles.other_levels
    };
    let layout = tx_styles.placeholders.levels(ph_type, ph_idx);
    let text_body = Body {
        theme,
        rels,
        scale: if table_overrides.is_some() {
            1.0
        } else {
            parse_body_props(sp_body).font_scale.unwrap_or(1.0)
        },
        slide_number,
    };
    let mut counters = Counters::default();
    let mut out = Vec::new();
    for (name, block) in children(inner) {
        if name != "p" {
            continue;
        }
        let content = body(block);
        let level = child(content, "pPr")
            .and_then(|p| find_attr(attrs(p), "lvl"))
            .and_then(|v| v.parse::<i64>().ok())
            .unwrap_or(0)
            .clamp(0, 8);
        let level = u8::try_from(level).unwrap_or(0);
        let key = i8::try_from(level).unwrap_or(0);
        let mut inherited = PptxLevelStyle::default();
        apply_levels(&mut inherited, &[&tx_styles.default_levels, master], key);
        if let Some(layout) = layout {
            apply_levels(&mut inherited, &[layout], key);
        }
        // The shape style replaces document defaults, but not a color its placeholder supplies (#4533).
        if let Some(color) = font_ref_color
            && (ph_type.is_none() || inherited.color.is_none())
        {
            inherited.color = Some(color.to_string());
        }
        apply_levels(&mut inherited, &[&shape_levels], key);
        if let Some(overrides) = table_overrides.as_deref_mut() {
            if let Some(ppr) = child(content, "pPr") {
                inherited.merge_from(&PptxLevelStyle::read(ppr, theme, rels));
            }
            overrides.push(table_run_overrides(content, &inherited, theme));
            inherited.font_size.get_or_insert(11.0);
            inherited.font_family = inherited.font_family.or_else(|| theme.minor_font.clone());
            inherited.east_asia_font = inherited.east_asia_font.or_else(|| theme.minor_ea.clone());
            inherited.cs_font = inherited.cs_font.or_else(|| theme.minor_cs.clone());
        }
        out.push(paragraph(
            content,
            inherited,
            level,
            &mut counters,
            &text_body,
        ));
    }
    out
}
