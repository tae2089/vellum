//! Table styles: `w:basedOn`, the whole-table part and the conditional regions.

use super::props::look_flag;
use super::xml::{child, first, hex, val};
use crate::docx::run_effects::DocxShadingPattern;
use crate::docx::styles::{
    DocxStyleDef, parse_ppr_style, parse_rpr_style, strip_tag_block, w_attr,
};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;

const MAX_STYLE_DEPTH: usize = 16;

/// The fill `w:shd` states: a colour, "" where it clears an inherited one, or nothing.
pub(super) fn shading_fill(xml: &str) -> Option<String> {
    let (attrs, _) = first(xml, "shd")?;
    let fill = w_attr(attrs, "fill").map(str::to_ascii_lowercase);
    let pattern = w_attr(attrs, "val").map(str::to_ascii_lowercase);
    let empty = matches!(fill.as_deref(), Some("auto" | "none"));
    let clear = matches!(pattern.as_deref(), None | Some("clear"));
    if pattern.as_deref() == Some("nil") || (empty && clear) {
        return Some(String::new());
    }
    hex(fill.as_deref())
}

/// What `w:shd` says of a pattern: `Cleared` wins over an inherited one.
#[derive(Clone, Default)]
pub(super) enum Pattern {
    #[default]
    Unset,
    Cleared,
    Set(DocxShadingPattern),
}

impl Pattern {
    pub(super) fn value(self) -> Option<DocxShadingPattern> {
        match self {
            Self::Set(pattern) => Some(pattern),
            Self::Unset | Self::Cleared => None,
        }
    }
}

pub(super) fn shading_pattern(xml: &str) -> Pattern {
    let Some((attrs, _)) = first(xml, "shd") else {
        return Pattern::Unset;
    };
    let pattern = w_attr(attrs, "val").filter(|p| !matches!(*p, "clear" | "nil" | ""));
    pattern.map_or(Pattern::Cleared, |p| {
        Pattern::Set(DocxShadingPattern {
            pattern: p.to_string(),
            color: hex(w_attr(attrs, "color")).unwrap_or_else(|| "#000000".to_string()),
        })
    })
}

/// Colour and width of the first visible border edge in `borders`.
pub(super) fn border_summary(borders: &str) -> (Option<String>, Option<f64>) {
    for tag in ["top", "bottom", "left", "right", "insideH", "insideV"] {
        let Some((attrs, _)) = first(borders, tag) else {
            continue;
        };
        let style = w_attr(attrs, "val").map(str::to_ascii_lowercase);
        if matches!(style.as_deref(), Some("none" | "nil")) {
            continue;
        }
        let color = hex(w_attr(attrs, "color"));
        let size = w_attr(attrs, "sz")
            .and_then(|v| v.parse::<f64>().ok())
            .filter(|v| v.is_finite() && *v > 0.0)
            .map(|v| (v / 8.0).max(0.5));
        if color.is_some() || size.is_some() {
            return (color, size);
        }
    }
    (None, None)
}

/// What one part of a table style gives a cell.
#[derive(Clone, Default)]
pub(super) struct Region {
    pub def: DocxStyleDef,
    pub shading: Option<String>,
    pub pattern: Pattern,
    pub border_color: Option<String>,
    pub border_size: Option<f64>,
    pub v_align: Option<String>,
}

impl Region {
    fn parse(xml: &str) -> Self {
        let tc_pr = first(xml, "tcPr").map_or("", |b| b.1);
        let mut def = DocxStyleDef::default();
        if let Some((_, ppr)) = first(xml, "pPr") {
            def.apply_over(&parse_ppr_style(ppr));
        }
        if let Some((_, rpr)) = first(xml, "rPr") {
            def.apply_over(&parse_rpr_style(rpr));
        }
        let borders = first(tc_pr, "tcBorders")
            .or_else(|| first(xml, "tblBorders"))
            .map_or("", |b| b.1);
        let (border_color, border_size) = border_summary(borders);
        Self {
            def,
            shading: shading_fill(tc_pr),
            pattern: shading_pattern(tc_pr),
            border_color,
            border_size,
            v_align: val(tc_pr, "vAlign").map(str::to_string),
        }
    }

    /// `over` on top of this region.
    fn apply(&mut self, over: &Self) {
        self.def.apply_over(&over.def);
        let take = |to: &mut Option<String>, from: &Option<String>| {
            if from.is_some() {
                to.clone_from(from);
            }
        };
        take(&mut self.shading, &over.shading);
        take(&mut self.border_color, &over.border_color);
        take(&mut self.v_align, &over.v_align);
        self.border_size = over.border_size.or(self.border_size);
        if !matches!(over.pattern, Pattern::Unset) {
            self.pattern.clone_from(&over.pattern);
        }
    }
}

/// The conditional parts in the order they are laid over each other.
const PARTS: [&str; 12] = [
    "band1vert",
    "band2vert",
    "band1horz",
    "band2horz",
    "firstrow",
    "lastrow",
    "firstcol",
    "lastcol",
    "nwcell",
    "necell",
    "swcell",
    "secell",
];

#[derive(Default)]
pub(super) struct TableStyle {
    whole: Region,
    parts: [Option<Region>; PARTS.len()],
    shading: Option<String>,
    border: (Option<String>, Option<f64>),
    row_band: usize,
    col_band: usize,
}

#[derive(Clone, Copy, Default)]
#[allow(clippy::struct_excessive_bools)]
pub(super) struct TableLook {
    pub first_row: bool,
    pub last_row: bool,
    pub first_col: bool,
    pub last_col: bool,
    pub band_row: bool,
    pub band_col: bool,
}

#[derive(Clone, Copy)]
pub(super) struct CellPosition {
    pub row: usize,
    pub last_row: usize,
    pub col_start: usize,
    pub col_end: usize,
    pub total_cols: usize,
}

impl TableStyle {
    /// The style `id` with its `w:basedOn` chain, root first.
    pub(super) fn resolve<'a>(id: &str, xml_of: impl Fn(&str) -> Option<&'a str>) -> Option<Self> {
        let mut chain: Vec<(&str, &str)> = Vec::new();
        let mut next = Some(id.to_string());
        while let Some(current) = next.take() {
            if chain.len() > MAX_STYLE_DEPTH
                || chain.iter().any(|(_, x)| Some(*x) == xml_of(&current))
            {
                break;
            }
            let Some(xml) = xml_of(&current) else { break };
            let body = split_block(xml).1;
            next = val(body, "basedOn").map(str::to_string);
            chain.push((body, xml));
        }
        if chain.is_empty() {
            return None;
        }
        let mut style = Self::default();
        for (body, _) in chain.into_iter().rev() {
            style.apply(body);
        }
        Some(style)
    }

    fn apply(&mut self, body: &str) {
        let own = strip_tag_block(body, "tblStylePr");
        let tbl_pr = child(&own, "tblPr");
        let mut whole = Region::parse(&own);
        (whole.border_color, whole.border_size) = (None, None);
        self.whole.apply(&whole);
        if let Some(shading) = shading_fill(tbl_pr) {
            self.shading = Some(shading);
        }
        let (color, size) = border_summary(child(tbl_pr, "tblBorders"));
        self.border = (color.or(self.border.0.take()), size.or(self.border.1));
        let band = |tag| val(tbl_pr, tag).and_then(|v| v.parse::<usize>().ok());
        self.row_band = band("tblStyleRowBandSize").unwrap_or(self.row_band);
        self.col_band = band("tblStyleColBandSize").unwrap_or(self.col_band);
        for block in find_tag_blocks(body, "tblStylePr") {
            let (attrs, inner) = split_block(block);
            let kind = w_attr(attrs, "type")
                .unwrap_or_default()
                .to_ascii_lowercase();
            let kind = if kind == "band1h" { "band1horz" } else { &kind };
            if let Some(slot) = PARTS.iter().position(|p| *p == kind)
                && let Some(part) = self.parts.get_mut(slot)
            {
                part.get_or_insert_default().apply(&Region::parse(inner));
            }
        }
    }

    fn has(&self, name: &str) -> bool {
        PARTS
            .iter()
            .position(|p| *p == name)
            .is_some_and(|i| self.parts.get(i).is_some_and(Option::is_some))
    }

    /// Which conditional parts `w:tblLook` turns on.
    pub(super) fn look(style: Option<&Self>, tbl_pr: &str) -> TableLook {
        let has = |name| style.is_some_and(|s| s.has(name));
        let flag = |name, bit, defined, inverted| look_flag(tbl_pr, name, bit, defined, inverted);
        TableLook {
            first_row: flag("firstRow", 0x0020, has("firstrow"), false),
            last_row: flag("lastRow", 0x0040, has("lastrow"), false),
            first_col: flag("firstColumn", 0x0080, has("firstcol"), false),
            last_col: flag("lastColumn", 0x0100, has("lastcol"), false),
            band_row: flag(
                "noHBand",
                0x0200,
                has("band1horz") || has("band2horz"),
                true,
            ),
            band_col: flag(
                "noVBand",
                0x0400,
                has("band1vert") || has("band2vert"),
                true,
            ),
        }
    }

    /// The whole-table part with the cell's conditional regions on top, and the table's own
    /// fill and border where no region gives one.
    pub(super) fn cell(&self, look: TableLook, at: CellPosition) -> Region {
        let top = look.first_row && at.row == 0;
        let bottom = look.last_row && at.row == at.last_row;
        let left = look.first_col && at.col_start == 0;
        let right = look.last_col && at.col_end >= at.total_cols;
        // Bands count from the first row or column that is not a header or first column.
        let second = |index: usize, lead: bool, size: usize| {
            index
                .checked_sub(usize::from(lead))
                .map(|i| (i / size.max(1)) % 2 == 1)
        };
        let col_band = (look.band_col && !left && !right)
            .then(|| second(at.col_start, look.first_col, self.col_band) == Some(true));
        let row_band = (look.band_row && !top && !bottom)
            .then(|| second(at.row, look.first_row, self.row_band) == Some(true));
        let on = [
            col_band == Some(false),
            col_band == Some(true),
            row_band == Some(false),
            row_band == Some(true),
            top,
            bottom,
            left,
            right,
            top && left,
            top && right,
            bottom && left,
            bottom && right,
        ];
        let mut out = self.whole.clone();
        for (part, on) in self.parts.iter().zip(on) {
            if let Some(part) = part.as_ref().filter(|_| on) {
                out.apply(part);
            }
        }
        out.shading = out.shading.or_else(|| self.shading.clone());
        out.border_color = out.border_color.or_else(|| self.border.0.clone());
        out.border_size = out.border_size.or(self.border.1);
        out
    }
}
