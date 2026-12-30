//! DOCX list numbering: levels, overrides, style links and the marker of each paragraph
//! (#3890, #1659, #2768, #3366).

pub(crate) mod levels;

use std::collections::HashMap;

pub use crate::docx::numbering::levels::parse_numbering_xml;
use crate::docx::numbering::levels::{NumberingLevel, PicBulletDef};
use crate::docx::numbering_fmt::format_num_value;
use crate::docx::styles::{
    DocxStyleDef, ParsedStyles, merge_char_style, parse_rpr_style, run_style,
};
use crate::docx::types::{DocxImageBlock, DocxRunStyle};
use crate::xlsx::links::SheetRel;

const MAX_MARKER_CHARS: usize = 255;

/// What a paragraph takes from its list level.
#[derive(Debug, Default)]
pub struct ListMarkerOutput {
    pub marker: Option<String>,
    pub marker_style: Option<DocxRunStyle>,
    pub indent_left: Option<f64>,
    pub first_line_indent: Option<f64>,
    pub pic_bullet: Option<DocxImageBlock>,
    pub align: Option<&'static str>,
    pub suffix: Option<&'static str>,
    /// The marker is hidden text, so the first line does not hang.
    pub hidden: bool,
}

/// The style of a marker, and whether it is hidden.
#[derive(Debug, Default)]
pub(crate) struct MarkerStyle {
    style: Option<DocxRunStyle>,
    hidden: bool,
}

#[derive(Debug, Default)]
pub struct DocxNumbering {
    /// Levels by `w:numId`, with style links followed and overrides applied.
    pub(crate) nums: HashMap<String, HashMap<usize, NumberingLevel>>,
    pub(crate) pic_bullets: HashMap<String, PicBulletDef>,
    by_list: HashMap<String, HashMap<usize, usize>>,
    by_abstract: HashMap<String, HashMap<usize, usize>>,
    pub warnings: Vec<String>,
    pub missing_pic_bullet: bool,
}

fn warn_once(warnings: &mut Vec<String>, msg: &str) {
    if !warnings.iter().any(|w| w == msg) {
        warnings.push(msg.to_string());
    }
}

/// The first `max` characters of a text.
pub(crate) fn clamp_chars(text: &str, max: usize) -> &str {
    text.char_indices()
        .nth(max)
        .map_or(text, |(i, _)| &text[..i])
}

impl DocxNumbering {
    fn level(&self, num_id: &str, ilvl: usize) -> Option<&NumberingLevel> {
        let levels = self.nums.get(num_id)?;
        levels.get(&ilvl).or_else(|| levels.get(&0))
    }

    /// The list level's run properties go over those of the paragraph mark.
    pub(crate) fn marker_style(
        &self,
        num_id: &str,
        ilvl: usize,
        mark_xml: &str,
        inherited: &DocxStyleDef,
        styles: &ParsedStyles,
    ) -> MarkerStyle {
        let level = self.level(num_id, ilvl).map_or("", |l| l.r_pr.as_str());
        if level.is_empty() && mark_xml.is_empty() {
            return MarkerStyle::default();
        }
        let mut def = inherited.clone();
        let named = if level.contains("rStyle") {
            level
        } else {
            mark_xml
        };
        merge_char_style(&mut def, named, styles);
        def.apply_rpr_over(&parse_rpr_style(mark_xml));
        def.apply_rpr_over(&parse_rpr_style(level));
        MarkerStyle {
            hidden: def.vanish == Some(true),
            style: Some(run_style(&def)),
        }
    }

    /// Lower levels start again after a higher one, unless `w:lvlRestart` says otherwise.
    fn reset_deeper(
        counters: Option<&mut HashMap<usize, usize>>,
        levels: Option<&HashMap<usize, NumberingLevel>>,
        ilvl: usize,
    ) {
        if let Some(counters) = counters {
            counters.retain(|level, _| {
                let restart = levels.and_then(|l| l.get(level)?.restart);
                *level <= ilvl || restart.is_some_and(|r| r != ilvl + 1)
            });
        }
    }

    fn picture(
        &mut self,
        id: &str,
        rels: Option<&HashMap<String, SheetRel>>,
        existing: Option<&[String]>,
    ) -> Option<DocxImageBlock> {
        let found = self.pic_bullets.get(id).and_then(|pb| {
            let rel = rels?.get(&pb.r_id).filter(|rel| !rel.is_external)?;
            let path = rel.target.trim_start_matches('/').to_string();
            let known =
                existing.is_none_or(|list| list.iter().any(|e| e.eq_ignore_ascii_case(&path)));
            known.then_some(DocxImageBlock {
                kind: "image",
                media_path: path,
                width_pt: pb.width_pt,
                height_pt: pb.height_pt,
                alt: None,
                floating: None,
                anchor: None,
                align: None,
                picture_style: None,
                keep_inline: false,
            })
        });
        self.missing_pic_bullet |= found.is_none();
        found
    }

    /// Counts this paragraph and spells its number.
    fn count(&mut self, num_id: &str, ilvl: usize, level: &NumberingLevel) -> String {
        let shared = level
            .abstract_id
            .as_ref()
            .filter(|_| !level.start_override)
            .cloned();
        let list = self.by_list.entry(num_id.to_string()).or_default();
        let current = if let Some(id) = &shared {
            let counters = self.by_abstract.entry(id.clone()).or_default();
            let next = counters.get(&ilvl).map_or(level.start, |v| v + 1);
            counters.insert(ilvl, next);
            next
        } else {
            list.get(&ilvl).map_or(level.start, |v| v + 1)
        };
        list.insert(ilvl, current);

        let mut out = String::new();
        let mut rest = level.text.as_str();
        while let Some(at) = rest.find('%') {
            out.push_str(&rest[..at]);
            let digit = rest.as_bytes().get(at + 1).copied().unwrap_or(0);
            if !(b'1'..=b'9').contains(&digit) {
                out.push('%');
                rest = &rest[at + 1..];
                continue;
            }
            let target = usize::from(digit - b'1');
            let def = self.nums.get(num_id).and_then(|levels| levels.get(&target));
            let value = def
                .filter(|d| !d.start_override)
                .and_then(|d| self.by_abstract.get(d.abstract_id.as_ref()?)?.get(&target))
                .or_else(|| self.by_list.get(num_id)?.get(&target))
                .copied()
                .unwrap_or_else(|| def.map_or(1, |d| d.start));
            let fmt = if level.legal {
                "decimal"
            } else {
                def.map_or(level.fmt.as_str(), |d| d.fmt.as_str())
            };
            out.push_str(&format_num_value(value, fmt, &mut self.warnings));
            rest = &rest[at + 2..];
        }
        out + rest
    }

    fn clamp_marker(&mut self, text: &str, level_cut: bool) -> String {
        let shown = clamp_chars(text, MAX_MARKER_CHARS);
        if level_cut || shown.len() < text.len() {
            let msg = format!("DOCX list marker truncated to {MAX_MARKER_CHARS} characters.");
            warn_once(&mut self.warnings, &msg);
        }
        shown.to_string()
    }

    pub(crate) fn next_marker_full(
        &mut self,
        num_id: &str,
        ilvl: usize,
        mark: MarkerStyle,
        num_rels: Option<&HashMap<String, SheetRel>>,
        existing_media: Option<&[String]>,
    ) -> ListMarkerOutput {
        #[allow(clippy::cast_precision_loss)]
        let usual_indent = (ilvl > 0).then(|| ilvl.min(8) as f64 * 18.0);
        let Some(level) = self.level(num_id, ilvl).cloned() else {
            return ListMarkerOutput {
                marker: (!mark.hidden).then(|| "•".to_string()),
                marker_style: mark.style,
                indent_left: usual_indent,
                hidden: mark.hidden,
                ..Default::default()
            };
        };
        // Even a level without a numeric label starts a new parent group.
        let levels = self.nums.get(num_id);
        Self::reset_deeper(self.by_list.get_mut(num_id), levels, ilvl);
        let shared = level.abstract_id.as_deref().unwrap_or("");
        Self::reset_deeper(self.by_abstract.get_mut(shared), levels, ilvl);

        let mut pic_bullet = None;
        let marker = if level.fmt == "none" {
            None
        } else if let Some(id) = &level.pic_bullet_id {
            pic_bullet = self.picture(id, num_rels, existing_media);
            Some("•".to_string())
        } else if level.fmt == "bullet" {
            let printable = level.text.trim().chars().next();
            let text = if printable.is_none_or(|c| ('\u{e000}'..='\u{f8ff}').contains(&c)) {
                let style = parse_rpr_style(&level.r_pr);
                let bullet_font = style.font_family.or(style.h_ansi_font);
                crate::ooxml_symbols::map_symbol_bullet_char(&level.text, bullet_font.as_deref())
            } else {
                self.clamp_marker(&level.text, level.text_cut)
            };
            Some(text)
        } else {
            let text = self.count(num_id, ilvl, &level);
            Some(self.clamp_marker(&text, level.text_cut))
        };
        ListMarkerOutput {
            marker: marker.filter(|m| !mark.hidden && !m.is_empty()),
            marker_style: mark.style,
            indent_left: level.indent_left.or(usual_indent),
            first_line_indent: level.first_line_indent,
            pic_bullet: pic_bullet.filter(|_| !mark.hidden),
            align: level.align,
            suffix: level.suffix,
            hidden: mark.hidden,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::parse_numbering_xml;

    #[test]
    fn omitted_bullet_lvl_text_defaults_to_bullet_glyph() {
        let xml = r#"<w:numbering>
            <w:abstractNum w:abstractNumId="1"><w:lvl><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
            <w:num w:numId="10"><w:abstractNumId w:val="1"/></w:num>
        </w:numbering>"#;
        let mut num = parse_numbering_xml(xml);
        let out = num.next_marker_full("10", 0, super::MarkerStyle::default(), None, None);
        assert_eq!(out.marker.as_deref(), Some("•"));
    }
}
