//! Bullets and the nine level list styles (`a:lstStyle`).

use std::collections::HashMap;

pub(crate) use crate::pptx::symbol_bullets::map_symbol_bullet_char;
use crate::pptx::text::style::{Decor, Spacing, run_paint, typeface};
use crate::pptx::text::xml::{attr, attrs, body, child};
use crate::pptx::text_props::parse_tab_stops;
use crate::pptx::text_types::{PptxRunPaint, PptxTabStop};
use crate::pptx::theme::{PptxThemeColors, resolve_drawing_color};
use crate::xlsx::links::SheetRel;
use crate::xml_stream::find_attr;

pub(crate) const UNRESOLVED_BLIP_WARNING: &str =
    "PPTX picture bullet (a:buBlip) could not be resolved; using fallback bullet.";

/// The marker of a paragraph or list level; `None` fields are inherited.
#[derive(Debug, Clone, Default)]
#[allow(clippy::struct_excessive_bools)]
pub(crate) struct Bullet {
    pub none: bool,
    pub character: Option<String>,
    pub auto_num: Option<String>,
    pub font: Option<String>,
    pub font_tx: bool,
    pub color: Option<String>,
    pub color_tx: bool,
    pub size_pct: Option<f64>,
    pub size_pts: Option<f64>,
    pub size_tx: bool,
    /// A picture bullet, whether or not its picture was found.
    pub picture: bool,
    pub image_path: Option<String>,
}

fn number(block: &str) -> Option<f64> {
    find_attr(attrs(block), "val")
        .and_then(|v| v.parse::<f64>().ok())
        .filter(|v| *v > 0.0 && v.is_finite())
}

impl Bullet {
    pub(crate) fn read(
        inner: &str,
        theme: &PptxThemeColors,
        rels: &HashMap<String, SheetRel>,
    ) -> Self {
        let mut out = Self::default();
        if child(inner, "buClrTx").is_some() {
            out.color_tx = true;
        } else {
            out.color = child(inner, "buClr").and_then(|c| resolve_drawing_color(body(c), theme));
        }
        if child(inner, "buSzTx").is_some() {
            out.size_tx = true;
        } else {
            out.size_pts = child(inner, "buSzPts")
                .and_then(number)
                .map(|v| (v / 100.0).clamp(1.0, 4000.0));
            if out.size_pts.is_none() {
                out.size_pct = child(inner, "buSzPct")
                    .and_then(number)
                    .map(|v| (v / 100_000.0).clamp(0.25, 4.0));
            }
        }
        if child(inner, "buFontTx").is_some() {
            out.font_tx = true;
        } else {
            out.font = child(inner, "buFont")
                .and_then(|f| attr(f, "typeface"))
                .map(|f| f.trim().to_string())
                .filter(|f| !f.is_empty());
        }
        if child(inner, "buNone").is_some() {
            out.none = true;
        } else if let Some(blip) = child(inner, "buBlip") {
            out.picture = true;
            out.image_path = child(body(blip), "blip")
                .and_then(|b| attr(b, "r:embed"))
                .and_then(|id| rels.get(&id))
                .filter(|rel| !rel.is_external && !rel.target.contains(':'))
                .map(|rel| rel.target.clone());
        } else if let Some(c) = child(inner, "buChar") {
            out.character = Some(attr(c, "char").unwrap_or_default());
        } else if let Some(auto) = child(inner, "buAutoNum") {
            out.auto_num = Some(attr(auto, "type").unwrap_or_else(|| "arabicPeriod".to_string()));
        }
        out
    }

    /// Takes what `over` states; each kind of marker replaces the others.
    pub(crate) fn merge(&mut self, over: &Self) {
        if over.color_tx {
            (self.color, self.color_tx) = (None, true);
        } else if over.color.is_some() {
            (self.color, self.color_tx) = (over.color.clone(), false);
        }
        if over.size_tx {
            (self.size_pct, self.size_pts, self.size_tx) = (None, None, true);
        } else if over.size_pts.is_some() || over.size_pct.is_some() {
            (self.size_pct, self.size_pts, self.size_tx) = (over.size_pct, over.size_pts, false);
        }
        if over.font_tx {
            (self.font, self.font_tx) = (None, true);
        } else if over.font.is_some() {
            (self.font, self.font_tx) = (over.font.clone(), false);
        }
        if over.none {
            self.none = true;
            (self.character, self.auto_num, self.image_path) = (None, None, None);
            self.picture = false;
        } else if over.picture || over.auto_num.is_some() {
            self.none = false;
            self.character = None;
            (self.picture, self.image_path) = (over.picture, over.image_path.clone());
            self.auto_num.clone_from(&over.auto_num);
        } else if over.character.is_some() {
            self.none = false;
            self.character.clone_from(&over.character);
            (self.auto_num, self.image_path, self.picture) = (None, None, false);
        }
    }

    /// The written character in the font the bullet takes.
    pub(crate) fn glyph(&self) -> Option<String> {
        let character = self.character.as_deref()?;
        let font = self.font.as_deref().filter(|_| !self.font_tx);
        Some(map_symbol_bullet_char(character, font))
    }
}

/// What a paragraph or list level passes to its runs.
#[derive(Debug, Clone, Default)]
pub(crate) struct PptxLevelStyle {
    pub font_size: Option<f64>,
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub color: Option<String>,
    pub font_family: Option<String>,
    pub east_asia_font: Option<String>,
    pub cs_font: Option<String>,
    pub decor: Decor,
    /// `Some` of nothing still replaces an inherited gradient or outline.
    pub paint: Option<PptxRunPaint>,
    pub align: Option<&'static str>,
    pub margin_left: Option<f64>,
    pub margin_right: Option<f64>,
    pub indent: Option<f64>,
    pub font_align: Option<String>,
    pub tab_stops: Option<Vec<PptxTabStop>>,
    pub def_tab_sz: Option<f64>,
    pub line_spacing: Option<Spacing>,
    pub space_before: Option<Spacing>,
    pub space_after: Option<Spacing>,
    pub bullet: Bullet,
}

pub(crate) fn alignment(value: &str) -> Option<&'static str> {
    match value {
        "dist" => Some("distributed"),
        "ctr" => Some("center"),
        "r" => Some("right"),
        "l" => Some("left"),
        "just" | "justLow" => Some("justify"),
        _ => None,
    }
}

/// A length in EMU as points.
pub(crate) fn emu(header: &str, name: &str) -> Option<f64> {
    find_attr(header, name)
        .and_then(|v| v.parse::<i64>().ok())
        .and_then(|v| i32::try_from(v).ok())
        .map(|v| f64::from(v) / 12_700.0)
}

impl PptxLevelStyle {
    pub(crate) fn merge_from(&mut self, over: &Self) {
        macro_rules! take {
            ($($field:ident),*) => {$(
                if over.$field.is_some() {
                    self.$field.clone_from(&over.$field);
                }
            )*};
        }
        take!(
            font_size,
            bold,
            italic,
            color,
            font_family,
            east_asia_font,
            cs_font,
            paint,
            align,
            margin_left,
            margin_right,
            indent,
            font_align,
            tab_stops,
            def_tab_sz,
            line_spacing,
            space_before,
            space_after
        );
        self.decor.merge(&over.decor);
        self.bullet.merge(&over.bullet);
    }

    fn read_default_run(&mut self, inner: &str, theme: &PptxThemeColors) {
        let Some(run) = child(inner, "defRPr") else {
            return;
        };
        let (header, content) = (attrs(run), body(run));
        self.font_size = find_attr(header, "sz")
            .and_then(|v| v.parse::<u32>().ok())
            .filter(|v| *v > 0)
            .map(|v| f64::from(v) / 100.0);
        self.bold = crate::pptx::text::xml::flag(find_attr(header, "b"));
        self.italic = crate::pptx::text::xml::flag(find_attr(header, "i"));
        self.decor = Decor::read(header);
        let paints = ["solidFill", "gradFill", "noFill", "ln", "uFill"]
            .iter()
            .any(|name| child(content, name).is_some());
        if paints
            || ["u", "cap", "strike"]
                .iter()
                .any(|n| find_attr(header, n).is_some())
        {
            self.paint = Some(run_paint(header, content, theme));
        }
        self.color =
            child(content, "solidFill").and_then(|fill| resolve_drawing_color(body(fill), theme));
        self.font_family = typeface(content, "latin", theme);
        self.east_asia_font = typeface(content, "ea", theme);
        self.cs_font = typeface(content, "cs", theme);
    }

    /// One `a:lvlNpPr`, given as the whole element.
    pub(crate) fn read(
        level: &str,
        theme: &PptxThemeColors,
        rels: &HashMap<String, SheetRel>,
    ) -> Self {
        let (header, inner) = (attrs(level), body(level));
        let mut out = Self {
            align: find_attr(header, "algn").and_then(alignment),
            font_align: attr(level, "fontAlgn").filter(|v| !v.is_empty()),
            margin_left: emu(header, "marL").filter(|v| *v >= 0.0),
            margin_right: emu(header, "marR").filter(|v| *v >= 0.0),
            indent: emu(header, "indent"),
            def_tab_sz: emu(header, "defTabSz").filter(|v| *v > 0.0),
            tab_stops: parse_tab_stops(inner),
            line_spacing: Spacing::read(inner, "lnSpc"),
            space_before: Spacing::read(inner, "spcBef"),
            space_after: Spacing::read(inner, "spcAft"),
            bullet: Bullet::read(inner, theme, rels),
            ..Self::default()
        };
        out.read_default_run(inner, theme);
        out
    }
}

/// The levels of a list style by zero based number; `a:defPPr` is -1.
pub(crate) fn parse_lst_style(
    xml: &str,
    theme: &PptxThemeColors,
    rels: &HashMap<String, SheetRel>,
) -> HashMap<i8, PptxLevelStyle> {
    let mut map = HashMap::new();
    for (name, block) in crate::pptx::text::xml::children(xml) {
        let level = match name {
            "defPPr" => Some(-1),
            _ => name
                .strip_prefix("lvl")
                .and_then(|n| n.strip_suffix("pPr"))
                .and_then(|n| n.parse::<i8>().ok())
                .filter(|n| (1..=9).contains(n))
                .map(|n| n - 1),
        };
        if let Some(level) = level {
            map.entry(level)
                .or_insert_with(|| PptxLevelStyle::read(block, theme, rels));
        }
    }
    map
}

/// Lays `maps`, the later over the earlier, on `base`: every default first, then the level.
pub(crate) fn apply_levels(
    base: &mut PptxLevelStyle,
    maps: &[&HashMap<i8, PptxLevelStyle>],
    level: i8,
) {
    for key in [-1, level] {
        for map in maps {
            if let Some(style) = map.get(&key) {
                base.merge_from(style);
            }
        }
    }
}
