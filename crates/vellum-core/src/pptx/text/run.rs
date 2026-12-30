//! The runs of a paragraph: style, links, fields and formulas.

use std::collections::HashMap;

use crate::pptx::bullets::PptxLevelStyle;
use crate::pptx::text::omml;
use crate::pptx::text::style::{Decor, inherit_paint, run_paint, typeface};
use crate::pptx::text::xml::{attr, attrs, body, child, decode, flag, supported_choice};
use crate::pptx::text_types::PptxRun;
use crate::pptx::theme::{PptxThemeColors, resolve_drawing_color};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::find_attr;

const DEFAULT_COLOR: &str = "#0f172a";
const LINK_COLOR: &str = "#2563eb";

pub(crate) struct RunContext<'a> {
    pub theme: &'a PptxThemeColors,
    pub rels: &'a HashMap<String, SheetRel>,
    pub inherited: &'a PptxLevelStyle,
    pub scale: f64,
    pub slide_number: usize,
}

#[derive(Default)]
pub(crate) struct Link {
    pub hyperlink: Option<String>,
    pub dest_slide_path: Option<String>,
    pub tooltip: Option<String>,
}

fn safe_url(target: &str) -> bool {
    let lower = target.to_ascii_lowercase();
    ["http://", "https://", "mailto:"]
        .iter()
        .any(|scheme| lower.starts_with(scheme))
}

fn is_slide_part(target: &str) -> bool {
    let lower = format!("/{}", target.to_ascii_lowercase());
    lower
        .rsplit_once("/slides/slide")
        .and_then(|(_, rest)| rest.strip_suffix(".xml"))
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// The target of the `a:hlinkClick` among the children of `inner`.
pub(crate) fn link(inner: &str, rels: &HashMap<String, SheetRel>) -> Link {
    let Some(click) = child(inner, "hlinkClick") else {
        return Link::default();
    };
    let action = attr(click, "action")
        .unwrap_or_default()
        .to_ascii_lowercase();
    let tooltip = attr(click, "tooltip").filter(|t| !t.is_empty());
    let none = |tooltip| Link {
        tooltip,
        ..Link::default()
    };
    // Slide show moves name no relationship; they are resolved against the slide later.
    if let Some((_, jump)) = action.split_once("hlinkshowjump?jump=")
        && ["nextslide", "previousslide", "firstslide", "lastslide"].contains(&jump)
    {
        return Link {
            dest_slide_path: Some(format!("jump:{jump}")),
            ..none(tooltip)
        };
    }
    let target = attr(click, "r:id")
        .and_then(|id| rels.get(&id))
        .map(|rel| rel.target.as_str());
    match target {
        Some(t) if action.contains("hlinksldjump") || is_slide_part(t) => Link {
            dest_slide_path: Some(t.trim_start_matches('/').to_ascii_lowercase()),
            ..none(tooltip)
        },
        Some(t) if safe_url(t) => Link {
            hyperlink: Some(t.to_string()),
            ..none(tooltip)
        },
        _ => Link::default(),
    }
}

/// The style a run has before its own properties.
fn inherited_style(ctx: &RunContext<'_>) -> PptxRun {
    let level = ctx.inherited;
    let decor = &level.decor;
    PptxRun {
        font_size: level.font_size.unwrap_or(16.0) * ctx.scale,
        bold: level.bold.unwrap_or(false),
        italic: level.italic.filter(|i| *i),
        underline: decor.underline.filter(|u| *u),
        strike: decor.strike.filter(|s| *s),
        baseline: decor.baseline.filter(|b| *b != 0.0),
        letter_spacing_pt: decor
            .letter_spacing_pt
            .filter(|s| *s != 0.0)
            .map(|s| s * ctx.scale),
        paint: level
            .paint
            .clone()
            .filter(|p| *p != crate::pptx::text_types::PptxRunPaint::default()),
        font_family: level.font_family.clone(),
        east_asia_font: level.east_asia_font.clone(),
        cs_font: level.cs_font.clone(),
        color: level
            .color
            .clone()
            .unwrap_or_else(|| DEFAULT_COLOR.to_string()),
        ..PptxRun::default()
    }
}

/// The style of the run whose content is `inner`, and whether it is written in capitals.
pub(crate) fn style_of(inner: &str, ctx: &RunContext<'_>) -> (PptxRun, bool) {
    let mut run = inherited_style(ctx);
    let level = ctx.inherited;
    let Some(properties) = child(inner, "rPr") else {
        return (run, level.decor.cap_all == Some(true));
    };
    let (header, content) = (attrs(properties), body(properties));
    let size = find_attr(header, "sz")
        .and_then(|v| v.parse::<u32>().ok())
        .filter(|v| *v > 0);
    if let Some(size) = size {
        run.font_size = f64::from(size) / 100.0 * ctx.scale;
    }
    run.bold = flag(find_attr(header, "b")).unwrap_or(run.bold);
    run.italic = flag(find_attr(header, "i")).or(run.italic).filter(|i| *i);
    let mut decor = level.decor.clone();
    decor.merge(&Decor::read(header));
    run.underline = decor.underline.filter(|u| *u);
    run.strike = decor.strike.filter(|s| *s);
    run.baseline = decor.baseline.filter(|b| *b != 0.0);
    run.letter_spacing_pt = decor
        .letter_spacing_pt
        .filter(|s| *s != 0.0)
        .map(|s| s * ctx.scale);
    let color = child(content, "solidFill").and_then(|f| resolve_drawing_color(body(f), ctx.theme));
    run.paint = inherit_paint(
        &run_paint(header, content, ctx.theme),
        level.paint.as_ref(),
        color.is_some(),
        find_attr(header, "strike").is_some(),
    );
    run.highlight_color =
        child(content, "highlight").and_then(|h| resolve_drawing_color(body(h), ctx.theme));
    let run_lang = find_attr(header, "lang");
    for (name, slot) in [
        ("latin", &mut run.font_family),
        ("ea", &mut run.east_asia_font),
        ("cs", &mut run.cs_font),
    ] {
        if let Some(raw_node) = child(content, name)
            && let Some(tf) = attr(raw_node, "typeface")
        {
            if let Some(face) =
                crate::pptx::theme_extra::resolve_font_token_for_lang(ctx.theme, &tf, run_lang)
            {
                *slot = Some(face);
            }
        } else if let Some(face) = typeface(content, name, ctx.theme) {
            *slot = Some(face);
        }
    }
    let found = link(content, ctx.rels);
    let linked = found.hyperlink.is_some() || found.dest_slide_path.is_some();
    if linked {
        run.underline = Some(true);
    }
    run.color = color.unwrap_or_else(|| {
        if linked {
            ctx.theme.get("hlink").unwrap_or(LINK_COLOR).to_string()
        } else {
            run.color.clone()
        }
    });
    run.tooltip = found.tooltip;
    run.hyperlink = found.hyperlink;
    run.dest_slide_path = found.dest_slide_path;
    (run, decor.cap_all == Some(true))
}

/// Adds `text` in `style`; small capitals are written as smaller capitals.
fn append(runs: &mut Vec<PptxRun>, style: &PptxRun, text: String) {
    if text.is_empty() {
        return;
    }
    let small = style
        .paint
        .as_ref()
        .is_some_and(|p| p.small_caps == Some(true));
    if !small {
        runs.push(PptxRun {
            text,
            ..style.clone()
        });
        return;
    }
    let mut rest = text.as_str();
    while let Some(first) = rest.chars().next() {
        let lower = first.is_lowercase();
        let end = rest
            .find(|c: char| c.is_lowercase() != lower)
            .unwrap_or(rest.len());
        let (chunk, tail) = rest.split_at(end);
        let upper = chunk.to_uppercase();
        let mut run = style.clone();
        if upper != chunk {
            run.font_size *= 0.8;
        }
        run.text = upper;
        runs.push(run);
        rest = tail;
    }
}

fn run_text(inner: &str) -> String {
    find_tag_blocks(inner, "t")
        .into_iter()
        .map(|t| decode(body(t)))
        .collect()
}

#[derive(Default)]
pub(crate) struct Runs {
    pub items: Vec<PptxRun>,
    pub last: PptxRun,
    pub warning: Option<String>,
}

fn cased(text: String, capitals: bool) -> String {
    if capitals { text.to_uppercase() } else { text }
}

struct Formula {
    text: String,
    partial: bool,
}

/// The one line reading of the formulas in `xml`.
fn formula(xml: &str) -> Formula {
    let mut formulas = find_tag_blocks(xml, "oMath");
    if formulas.is_empty() {
        formulas.push(xml);
    }
    let mut parts = Vec::new();
    let mut partial = false;
    for source in formulas {
        let written = omml::plain(&omml::parse(source)).trim().to_string();
        if written.is_empty() {
            let raw = run_text(source).trim().to_string();
            if !raw.is_empty() {
                parts.push(raw);
                partial = true;
            }
        } else {
            partial |= written.contains("[unsupported math:");
            parts.push(written);
        }
    }
    Formula {
        text: parts.join(" "),
        partial,
    }
}

/// The run of a formula: its text stays on one line, a fraction is also kept stacked.
fn push_formula(out: &mut Runs, text: String, xml: &str) {
    let formulas: Vec<_> = find_tag_blocks(xml, "oMath")
        .into_iter()
        .map(omml::parse)
        .collect();
    let math = formulas.iter().any(|f| omml::has_fraction(f)).then(|| {
        let mut items = Vec::new();
        for (i, nodes) in formulas.iter().enumerate() {
            if i > 0 {
                items.push(crate::docx::math::DocxMathItem::Text(" ".to_string()));
            }
            omml::stack(nodes, 0, &mut items);
        }
        items
    });
    out.items.push(PptxRun {
        text,
        math,
        ..out.last.clone()
    });
}

const PARTIAL: &str = "PPTX math equation (a14:m) contains partially unsupported syntax.";
const FALLBACK: &str =
    "PPTX math equation (a14:m) could not be rendered; displaying fallback text.";
const NO_FALLBACK: &str =
    "PPTX math equation (a14:m) could not be rendered and has no fallback text.";

/// `mc:AlternateContent` in a paragraph: a formula, or what stands in for it.
fn alternate(out: &mut Runs, inner: &str, ctx: &RunContext<'_>) {
    let choice = child(inner, "Choice")
        .filter(|c| supported_choice(c))
        .map_or("", body);
    let fallback = child(inner, "Fallback").map_or("", body);
    if choice.is_empty() {
        for (name, run) in crate::pptx::text::xml::children(fallback) {
            if name == "r" {
                let (style, capitals) = style_of(body(run), ctx);
                append(&mut out.items, &style, cased(run_text(run), capitals));
            }
        }
        return;
    }
    let is_math = crate::xml_tag_scan::xml_has_local_tag(choice, "m")
        || crate::xml_tag_scan::xml_has_local_tag(choice, "oMath");
    if !choice.is_empty() && !is_math {
        let text = run_text(choice);
        if !text.is_empty() {
            push_formula(out, text, choice);
        }
        return;
    }
    let math = formula(choice);
    let substitute = run_text(fallback);
    let unsupported = math.text.is_empty() || math.text.contains("[unsupported math:");
    let (text, warning, fell_back) = if !math.text.is_empty() && !math.partial {
        (math.text, None, false)
    } else if !substitute.trim().is_empty() && unsupported {
        (substitute, Some(FALLBACK), true)
    } else if !math.text.is_empty() {
        (math.text, Some(PARTIAL), false)
    } else {
        (String::new(), Some(NO_FALLBACK), false)
    };
    if out.warning.is_none() {
        out.warning = warning.map(str::to_string);
    }
    if fell_back {
        let substitutes: Vec<_> = crate::pptx::text::xml::children(fallback)
            .into_iter()
            .filter(|(name, _)| *name == "r")
            .collect();
        if !substitutes.is_empty() {
            for (_, run) in substitutes {
                let (style, capitals) = style_of(body(run), ctx);
                append(&mut out.items, &style, cased(run_text(run), capitals));
            }
            return;
        }
    }
    if !text.is_empty() {
        push_formula(out, text, choice);
    }
}

/// The runs of the paragraph whose content is `inner`.
pub(crate) fn collect(inner: &str, ctx: &RunContext<'_>) -> Runs {
    let mut out = Runs {
        last: inherited_style(ctx),
        ..Runs::default()
    };
    for (name, block) in crate::pptx::text::xml::children(inner) {
        match name {
            "br" => out.items.push(PptxRun {
                text: "\n".to_string(),
                ..out.last.clone()
            }),
            "r" | "fld" => {
                let (style, capitals) = style_of(body(block), ctx);
                let number = name == "fld"
                    && attr(block, "type").is_some_and(|t| t.eq_ignore_ascii_case("slidenum"));
                let text = if number {
                    ctx.slide_number.to_string()
                } else {
                    run_text(body(block))
                };
                append(&mut out.items, &style, cased(text, capitals));
                out.last = style;
            }
            "AlternateContent" => alternate(&mut out, body(block), ctx),
            "m" | "oMathPara" | "oMath" => {
                let math = formula(block);
                if !math.text.is_empty() {
                    push_formula(&mut out, math.text, block);
                }
                if math.partial && out.warning.is_none() {
                    out.warning = Some(PARTIAL.to_string());
                }
            }
            _ => {}
        }
    }
    out
}
