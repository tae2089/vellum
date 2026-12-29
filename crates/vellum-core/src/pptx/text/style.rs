//! Run decoration, paint and spacing that runs and list levels read alike.

use crate::pptx::text::xml::{attr, attrs, body, child, children};
use crate::pptx::text_types::{PptxRunOutline, PptxRunPaint};
use crate::pptx::theme::{PptxThemeColors, parse_gradient_fill, resolve_drawing_color};
use crate::xml_stream::find_attr;

/// What `a:rPr`, `a:defRPr` and list levels say about the look of letters; absent stays unset.
#[derive(Debug, Clone, Default)]
pub(crate) struct Decor {
    pub underline: Option<bool>,
    pub strike: Option<bool>,
    pub cap_all: Option<bool>,
    /// Thousandths of a percent, as written.
    pub baseline: Option<f64>,
    /// Points, before autofit scaling.
    pub letter_spacing_pt: Option<f64>,
}

impl Decor {
    pub(crate) fn read(header: &str) -> Self {
        let number = |name: &str| find_attr(header, name).and_then(|v| v.parse::<i64>().ok());
        #[allow(clippy::cast_precision_loss)]
        let float = |name: &str| number(name).map(|v| v as f64);
        Self {
            underline: find_attr(header, "u")
                .filter(|v| !v.is_empty())
                .map(|v| v != "none"),
            strike: find_attr(header, "strike")
                .filter(|v| !v.is_empty())
                .map(|v| v != "noStrike"),
            cap_all: find_attr(header, "cap")
                .filter(|v| !v.is_empty())
                .map(|v| v.eq_ignore_ascii_case("all")),
            baseline: float("baseline"),
            letter_spacing_pt: float("spc").map(|v| v / 100.0),
        }
    }

    pub(crate) fn merge(&mut self, over: &Self) {
        self.underline = over.underline.or(self.underline);
        self.strike = over.strike.or(self.strike);
        self.cap_all = over.cap_all.or(self.cap_all);
        self.baseline = over.baseline.or(self.baseline);
        self.letter_spacing_pt = over.letter_spacing_pt.or(self.letter_spacing_pt);
    }
}

fn outline(ln: &str, theme: &PptxThemeColors) -> Option<PptxRunOutline> {
    if body(ln).contains("<a:noFill") {
        return None;
    }
    let width =
        find_attr(attrs(ln), "w").map_or(Some(12_700.0), |w| w.parse::<f64>().ok())? / 12_700.0;
    let color = resolve_drawing_color(body(ln), theme)?;
    (width > 0.0 && width.is_finite()).then_some(PptxRunOutline { width, color })
}

/// The effects of a run that need more than its colour to be drawn.
pub(crate) fn run_paint(header: &str, inner: &str, theme: &PptxThemeColors) -> PptxRunPaint {
    let u = find_attr(header, "u").unwrap_or("");
    let mut paint = PptxRunPaint {
        small_caps: (find_attr(header, "cap") == Some("small")).then_some(true),
        underline: ["wavy", "wavyDbl", "wavyHeavy", "dbl"]
            .contains(&u)
            .then(|| u.to_string()),
        strike: (find_attr(header, "strike") == Some("dblStrike")).then(|| "dbl".to_string()),
        ..PptxRunPaint::default()
    };
    for (name, node) in children(inner) {
        match name {
            "noFill" => paint.no_fill = Some(true),
            "gradFill" => paint.gradient = parse_gradient_fill(node, theme),
            "uFill" => paint.underline_color = resolve_drawing_color(body(node), theme),
            "ln" => paint.outline = outline(node, theme),
            _ => {}
        }
    }
    paint
}

/// The run's own paint over the list level's; its own fill replaces an inherited gradient.
pub(crate) fn inherit_paint(
    own: &PptxRunPaint,
    inherited: Option<&PptxRunPaint>,
    has_color: bool,
    has_strike: bool,
) -> Option<PptxRunPaint> {
    let mut paint = inherited.cloned().unwrap_or_default();
    if has_strike {
        paint.strike = None;
    }
    if has_color || own.gradient.is_some() || own.no_fill.is_some() {
        paint.gradient = None;
        paint.no_fill = None;
    }
    paint.merge(own);
    (paint != PptxRunPaint::default()).then_some(paint)
}

/// A spacing as written: points, or a fraction of the font size or line.
#[derive(Debug, Clone, Copy)]
pub(crate) enum Spacing {
    Points(f64),
    Fraction(f64),
}

impl Spacing {
    fn value(parent: &str, name: &str, scale: f64) -> Option<f64> {
        let raw = attr(child(body(parent), name)?, "val")?;
        let raw = raw.trim();
        // Strict OOXML writes percentages as "150%" rather than 150000 (#2695).
        let (digits, scale) = raw.strip_suffix('%').map_or((raw, scale), |d| (d, 100.0));
        let value = digits.parse::<f64>().ok().filter(|v| v.is_finite())?;
        Some(value / scale)
    }

    pub(crate) fn read(ppr_body: &str, name: &str) -> Option<Self> {
        let parent = child(ppr_body, name)?;
        Self::value(parent, "spcPts", 100.0)
            .map(Self::Points)
            .or_else(|| Self::value(parent, "spcPct", 100_000.0).map(Self::Fraction))
    }

    /// Points, a fraction being taken of `font_size`.
    pub(crate) fn points(self, font_size: f64) -> f64 {
        match self {
            Self::Points(points) => points,
            Self::Fraction(fraction) => fraction * font_size,
        }
    }
}

/// The typeface of a direct `a:latin`, `a:ea` or `a:cs`, theme names resolved.
pub(crate) fn typeface(inner: &str, name: &str, theme: &PptxThemeColors) -> Option<String> {
    let raw = attr(child(inner, name)?, "typeface")?;
    let clean: String = raw
        .trim()
        .chars()
        .filter(|c| !matches!(c, '"' | '\r' | '\n' | ';'))
        .collect();
    if clean.is_empty() {
        return None;
    }
    theme.resolve_font_token(&clean)
}
