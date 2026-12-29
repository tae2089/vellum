//! What layout and master placeholders pass to the slide's placeholders (#2781, #3456).

use std::collections::HashMap;

use crate::pptx::bullets::{PptxLevelStyle, parse_lst_style};
use crate::pptx::text::xml::{attr, body, child};
use crate::pptx::text_props::{ParsedBodyProps, parse_body_props};
use crate::pptx::theme::PptxThemeColors;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;

type Levels = HashMap<i8, PptxLevelStyle>;

#[derive(Debug, Clone, Default)]
struct Placeholder {
    kind: Option<String>,
    idx: Option<String>,
    levels: Levels,
    props: ParsedBodyProps,
}

/// The placeholder styles of one layout over its master; master ones also answer by type.
#[derive(Debug, Clone, Default)]
pub struct PlaceholderStyles {
    /// The layout's, each over its master's, then the master's own.
    layout: Vec<Placeholder>,
    master: Vec<Placeholder>,
}

fn read(xml: &str, theme: &PptxThemeColors, rels: &HashMap<String, SheetRel>) -> Vec<Placeholder> {
    let mut out = Vec::new();
    for sp in find_tag_blocks(xml, "sp") {
        let Some(ph) = find_tag_blocks(sp, "ph").into_iter().next() else {
            continue;
        };
        let levels = find_tag_blocks(sp, "txBody")
            .into_iter()
            .next()
            .and_then(|tx| child(body(tx), "lstStyle"))
            .map_or_else(Levels::new, |ls| parse_lst_style(body(ls), theme, rels));
        out.push(Placeholder {
            kind: attr(ph, "type").map(|t| t.to_ascii_lowercase()),
            idx: attr(ph, "idx"),
            levels,
            props: parse_body_props(body(sp)),
        });
    }
    out
}

/// The master placeholder type that a layout placeholder of `kind` takes its styles from.
fn master_type(kind: Option<&str>) -> &str {
    match kind {
        Some("title" | "ctrtitle") => "title",
        Some(kind @ ("dt" | "ftr" | "sldnum")) => kind,
        _ => "body",
    }
}

fn put_over(own: &mut Placeholder, master: &Placeholder) {
    let mut levels = master.levels.clone();
    for (key, style) in own.levels.drain() {
        levels.entry(key).or_default().merge_from(&style);
    }
    own.levels = levels;
    own.props = std::mem::take(&mut own.props).over(&master.props);
}

impl PlaceholderStyles {
    #[must_use]
    pub(crate) fn build(
        master_xml: &str,
        layout_xml: &str,
        theme: &PptxThemeColors,
        master_rels: &HashMap<String, SheetRel>,
        layout_rels: &HashMap<String, SheetRel>,
    ) -> Self {
        let mut master = read(master_xml, theme, master_rels);
        for p in &mut master {
            p.kind = Some(master_type(p.kind.as_deref()).to_string());
        }
        let mut layout = read(layout_xml, theme, layout_rels);
        for own in &mut layout {
            let wanted = master_type(own.kind.as_deref()).to_string();
            if let Some(base) = master
                .iter()
                .rev()
                .find(|m| m.kind.as_ref() == Some(&wanted))
            {
                put_over(own, base);
            }
        }
        Self { layout, master }
    }

    fn find(&self, kind: Option<&str>, idx: Option<&str>) -> Option<&Placeholder> {
        let by_idx = idx.and_then(|i| {
            self.layout
                .iter()
                .rev()
                .find(|p| p.idx.as_deref() == Some(i))
        });
        by_idx.or_else(|| {
            let kind = kind?;
            let of_kind = |p: &&Placeholder| p.kind.as_deref() == Some(kind);
            self.layout
                .iter()
                .rev()
                .find(of_kind)
                .or_else(|| self.master.iter().rev().find(of_kind))
        })
    }

    pub(crate) fn levels(&self, kind: Option<&str>, idx: Option<&str>) -> Option<&Levels> {
        self.find(kind, idx).map(|p| &p.levels)
    }

    /// The box's own body properties over those of its placeholder.
    #[must_use]
    pub(crate) fn inherit_body(
        &self,
        own: ParsedBodyProps,
        kind: Option<&str>,
        idx: Option<&str>,
    ) -> ParsedBodyProps {
        match self.find(kind, idx) {
            Some(p) => own.over(&p.props),
            None => own,
        }
    }
}
