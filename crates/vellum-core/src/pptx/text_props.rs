//! PPTX tab stops and body properties.

use crate::pptx::shapes_geom::parse_emu_pt;
use crate::pptx::text::xml::{attrs, child};
use crate::pptx::theme::split_block;
use crate::pptx::types::{PptxBodyText, PptxBoxInsets, PptxTabStop};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::find_attr;

pub(crate) fn parse_tab_stops(ppr_body: &str) -> Option<Vec<PptxTabStop>> {
    let lst = find_tag_blocks(ppr_body, "tabLst").into_iter().next()?;
    let mut tabs = Vec::new();
    for tb in find_tag_blocks(split_block(lst).1, "tab") {
        let attrs = split_block(tb).0;
        let Some(pos_pt) = parse_emu_pt(attrs, "pos") else {
            continue;
        };
        let align = match find_attr(attrs, "algn") {
            Some("ctr") => "ctr",
            Some("r") => "r",
            Some("dec") => "dec",
            _ => "l",
        }
        .to_string();
        tabs.push(PptxTabStop { pos_pt, align });
    }
    (!tabs.is_empty()).then_some(tabs)
}

#[derive(Debug, Clone, Default)]
pub(crate) struct ParsedBodyProps {
    pub insets: Option<PptxBoxInsets>,
    /// Which of left, top, right and bottom are written: they alone replace inherited ones.
    written: [bool; 4],
    pub anchor: Option<String>,
    pub vert: Option<String>,
    pub num_col: Option<usize>,
    pub no_wrap: Option<bool>,
    pub font_scale: Option<f64>,
    pub body_text: Option<PptxBodyText>,
}

impl ParsedBodyProps {
    /// These properties over `inherited`; columns, wrapping and scale are not inherited.
    #[must_use]
    pub(crate) fn over(mut self, inherited: &Self) -> Self {
        self.insets = match (self.insets.take(), &inherited.insets) {
            (Some(own), Some(base)) => {
                let pick = |i: usize, own: f64, base: f64| if self.written[i] { own } else { base };
                Some(PptxBoxInsets {
                    left: pick(0, own.left, base.left),
                    top: pick(1, own.top, base.top),
                    right: pick(2, own.right, base.right),
                    bottom: pick(3, own.bottom, base.bottom),
                })
            }
            (own, base) => own.or_else(|| base.clone()),
        };
        for i in 0..4 {
            self.written[i] |= inherited.written[i];
        }
        self.anchor = self.anchor.or_else(|| inherited.anchor.clone());
        self.vert = self.vert.or_else(|| inherited.vert.clone());
        self.body_text = self.body_text.or_else(|| inherited.body_text.clone());
        self
    }
}

fn body_text(header: &str, inner: &str) -> Option<PptxBodyText> {
    let set = |name: &str| matches!(find_attr(header, name), Some("true" | "1"));
    let rotation = find_attr(header, "rot")
        .and_then(|v| v.parse::<f64>().ok())
        .map(|v| v / 60_000.0)
        .filter(|v| v.is_finite())
        .unwrap_or(0.0);
    let warp = child(inner, "prstTxWarp")
        .and_then(|w| find_attr(attrs(w), "prst"))
        .filter(|p| *p != "textNoShape");
    let arch = warp == Some("textArchUp");
    let overflow = find_attr(header, "vertOverflow");
    let text = PptxBodyText {
        anchor_center: set("anchorCtr"),
        rotation,
        arch,
        rtl_col: set("rtlCol").then_some(true),
        clip: (overflow == Some("clip")).then_some(true),
        ellipsis: (overflow == Some("ellipsis")).then_some(true),
        upright: set("upright").then_some(true),
        warp_preset: warp.map(str::to_string),
    };
    let any = text.anchor_center
        || rotation != 0.0
        || warp.is_some()
        || text.rtl_col.is_some()
        || text.clip.is_some()
        || text.ellipsis.is_some()
        || text.upright.is_some();
    any.then_some(text)
}

pub(crate) fn parse_body_props(sp_body: &str) -> ParsedBodyProps {
    let Some(tx_body) = find_tag_blocks(sp_body, "txBody").into_iter().next() else {
        return ParsedBodyProps::default();
    };
    let Some(body_pr) = child(split_block(tx_body).1, "bodyPr") else {
        return ParsedBodyProps::default();
    };
    let (header, inner) = split_block(body_pr);
    let sides = ["lIns", "tIns", "rIns", "bIns"]
        .map(|name| parse_emu_pt(header, name).filter(|v| *v >= 0.0));
    let written = sides.map(|s| s.is_some());
    let [left, top, right, bottom] = sides;
    let insets = written.contains(&true).then_some(PptxBoxInsets {
        left: left.unwrap_or(7.2),
        top: top.unwrap_or(3.6),
        right: right.unwrap_or(7.2),
        bottom: bottom.unwrap_or(3.6),
    });
    let font_scale = child(inner, "normAutofit")
        .and_then(|nf| find_attr(attrs(nf), "fontScale"))
        .and_then(|v| v.parse::<i64>().ok())
        .and_then(|v| u32::try_from(v).ok())
        .filter(|v| *v > 0 && *v < 100_000)
        .map(|v| f64::from(v) / 100_000.0);
    ParsedBodyProps {
        insets,
        written,
        anchor: find_attr(header, "anchor")
            .filter(|v| matches!(*v, "t" | "ctr" | "b"))
            .map(str::to_string),
        vert: find_attr(header, "vert")
            .filter(|v| !v.is_empty())
            .map(str::to_string),
        num_col: find_attr(header, "numCol")
            .and_then(|v| v.parse::<usize>().ok())
            .filter(|n| *n > 1),
        no_wrap: find_attr(header, "wrap")
            .is_some_and(|w| w.eq_ignore_ascii_case("none"))
            .then_some(true),
        font_scale,
        body_text: body_text(header, inner),
    }
}
