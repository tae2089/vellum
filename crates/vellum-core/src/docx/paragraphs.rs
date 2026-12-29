//! DOCX paragraph, run, revision, AlternateContent, and CJK script-split parser (#3890).

use std::borrow::Cow;

use crate::docx::numbering::DocxNumbering;
use crate::docx::styles::{ParsedStyles, parse_ppr_style, parse_rpr_style, resolve_style, w_attr};
use crate::docx::types::{DocxParagraph, DocxRun, DocxRunStyle};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::{decode_entities_bounded, find_attr};

pub const DOCX_MAX_RUNS: usize = 200_000;

/// Replaces `<mc:AlternateContent>...</mc:AlternateContent>` with its `<mc:Choice>` body
/// (or `<mc:Fallback>` when no Choice exists).
#[must_use]
pub fn strip_alternate_content(xml: &str) -> Cow<'_, str> {
    if !xml.contains("AlternateContent") {
        return Cow::Borrowed(xml);
    }
    let mut out = String::with_capacity(xml.len());
    let mut rest = xml;
    while let Some(pos) = rest.find("<mc:AlternateContent") {
        out.push_str(&rest[..pos]);
        let after = &rest[pos..];
        let Some(end_rel) = after.find("</mc:AlternateContent>") else {
            out.push_str(after);
            return Cow::Owned(out);
        };
        let block = &after[..end_rel + "</mc:AlternateContent>".len()];
        let picked = find_tag_blocks(block, "Choice")
            .into_iter()
            .next()
            .or_else(|| find_tag_blocks(block, "Fallback").into_iter().next())
            .map_or("", |b| split_block(b).1);
        out.push_str(picked);
        rest = &after[end_rel + "</mc:AlternateContent>".len()..];
    }
    out.push_str(rest);
    Cow::Owned(out)
}

/// Removes `<w:del>...</w:del>` deleted revision blocks.
#[must_use]
pub fn strip_deleted_revisions(xml: &str) -> Cow<'_, str> {
    if !xml.contains("<w:del") {
        return Cow::Borrowed(xml);
    }
    let mut out = String::with_capacity(xml.len());
    let mut rest = xml;
    while let Some(pos) = rest.find("<w:del") {
        let next_ch = rest.as_bytes().get(pos + 6).copied();
        if !matches!(next_ch, Some(b' ' | b'>' | b'/')) {
            out.push_str(&rest[..pos + 6]);
            rest = &rest[pos + 6..];
            continue;
        }
        out.push_str(&rest[..pos]);
        let after = &rest[pos..];
        let Some(end_rel) = after.find("</w:del>") else {
            return Cow::Owned(out);
        };
        rest = &after[end_rel + "</w:del>".len()..];
    }
    out.push_str(rest);
    Cow::Owned(out)
}

fn is_east_asia_char(c: char) -> bool {
    matches!(
        c as u32,
        0x1100..=0x11FF
            | 0x2E80..=0x9FFF
            | 0xAC00..=0xD7AF
            | 0xF900..=0xFAFF
            | 0xFE30..=0xFE4F
            | 0xFF00..=0xFFEF
    )
}

fn push_script_split_runs(
    out: &mut Vec<DocxRun>,
    text: &str,
    base_style: &DocxRunStyle,
    ea_font: Option<&str>,
) {
    let Some(ea) = ea_font.filter(|f| *f != base_style.font_family) else {
        out.push(DocxRun {
            text: text.to_string(),
            style: base_style.clone(),
            hyperlink: None,
            tooltip: None,
            bookmarks: None,
            footnote_ref_id: None,
            endnote_ref_id: None,
        });
        return;
    };
    let mut has_ea = false;
    let mut has_latin = false;
    for ch in text.chars() {
        if is_east_asia_char(ch) {
            has_ea = true;
        } else if ch.is_ascii_alphanumeric() {
            has_latin = true;
        }
    }
    if !has_ea {
        out.push(DocxRun {
            text: text.to_string(),
            style: base_style.clone(),
            hyperlink: None,
            tooltip: None,
            bookmarks: None,
            footnote_ref_id: None,
            endnote_ref_id: None,
        });
        return;
    }
    if !has_latin {
        let mut st = base_style.clone();
        st.font_family = ea.to_string();
        out.push(DocxRun {
            text: text.to_string(),
            style: st,
            hyperlink: None,
            tooltip: None,
            bookmarks: None,
            footnote_ref_id: None,
            endnote_ref_id: None,
        });
        return;
    }
    let mut cur_ea = is_east_asia_char(text.chars().next().unwrap_or(' '));
    let mut buf = String::new();
    for ch in text.chars() {
        let ch_ea = if ch == ' ' {
            cur_ea
        } else {
            is_east_asia_char(ch)
        };
        if ch_ea != cur_ea && !buf.is_empty() {
            let mut st = base_style.clone();
            if cur_ea {
                st.font_family = ea.to_string();
            }
            out.push(DocxRun {
                text: std::mem::take(&mut buf),
                style: st,
                hyperlink: None,
                tooltip: None,
                bookmarks: None,
                footnote_ref_id: None,
                endnote_ref_id: None,
            });
            cur_ea = ch_ea;
        }
        buf.push(ch);
    }
    if !buf.is_empty() {
        let mut st = base_style.clone();
        if cur_ea {
            st.font_family = ea.to_string();
        }
        out.push(DocxRun {
            text: buf,
            style: st,
            hyperlink: None,
            tooltip: None,
            bookmarks: None,
            footnote_ref_id: None,
            endnote_ref_id: None,
        });
    }
}

pub(crate) fn extract_run_text(r_body: &str, budget: &mut usize) -> String {
    let mut text = String::new();
    for t_blk in find_tag_blocks(r_body, "t") {
        let raw = split_block(t_blk).1;
        text.push_str(&decode_entities_bounded(raw, budget).unwrap_or_else(|_| raw.to_string()));
    }
    text
}

#[allow(clippy::too_many_lines)]
pub(crate) fn parse_paragraph_xml(
    p_xml: &str,
    styles: &ParsedStyles,
    numbering: &mut DocxNumbering,
    run_count: &mut usize,
    max_runs: usize,
) -> DocxParagraph {
    let cleaned_ac = strip_alternate_content(p_xml);
    let cleaned = strip_deleted_revisions(&cleaned_ac);
    let p_body = split_block(&cleaned).1;
    let ppr_body = find_tag_blocks(p_body, "pPr")
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).1);

    let style_id = find_tag_blocks(ppr_body, "pStyle")
        .into_iter()
        .next()
        .and_then(|b| w_attr(split_block(b).0, "val").map(str::to_string))
        .or_else(|| styles.default_para_style.clone());
    let mut eff = resolve_style(styles, style_id.as_deref());
    eff.apply_over(&parse_ppr_style(ppr_body));

    let mut list_marker = None;
    let mut list_indent = None;
    if let Some(num_pr) = find_tag_blocks(ppr_body, "numPr").into_iter().next() {
        let np_body = split_block(num_pr).1;
        let ilvl = find_tag_blocks(np_body, "ilvl")
            .into_iter()
            .next()
            .and_then(|b| w_attr(split_block(b).0, "val")?.parse::<usize>().ok())
            .unwrap_or(0);
        if let Some(num_id) = find_tag_blocks(np_body, "numId")
            .into_iter()
            .next()
            .and_then(|b| w_attr(split_block(b).0, "val"))
            && num_id != "0"
            && let Some((marker, ind)) = numbering.next_marker(num_id, ilvl)
        {
            list_marker = Some(marker);
            list_indent = Some(ind);
        }
    }

    let default_font_size = eff.font_size.unwrap_or(10.0);
    let default_font_family = eff
        .font_family
        .clone()
        .unwrap_or_else(|| "sans-serif".to_string());
    let has_space_after = eff.space_after.is_some();
    let base_style = DocxRunStyle {
        bold: eff.bold.unwrap_or(false),
        italic: eff.italic.unwrap_or(false),
        underline: eff.underline.unwrap_or(false),
        strike: eff.strike.unwrap_or(false),
        font_size: default_font_size,
        color: eff.color.clone().unwrap_or_else(|| "#111827".to_string()),
        highlight: None,
        font_family: default_font_family.clone(),
        east_asia_font_family: None,
        inline: None,
        ruby: None,
    };

    let mut runs = Vec::new();
    let mut decode_budget = 0usize;
    for r_blk in find_tag_blocks(p_body, "r") {
        let r_body = split_block(r_blk).1;
        let mut r_def = eff.clone();
        if let Some(rpr) = find_tag_blocks(r_body, "rPr").into_iter().next() {
            r_def.apply_over(&parse_rpr_style(split_block(rpr).1));
        }
        if r_def.vanish == Some(true) {
            continue;
        }
        let text = extract_run_text(r_body, &mut decode_budget);
        if text.is_empty() {
            continue;
        }
        if *run_count >= max_runs {
            break;
        }
        *run_count += 1;
        let st = DocxRunStyle {
            bold: r_def.bold.unwrap_or(base_style.bold),
            italic: r_def.italic.unwrap_or(base_style.italic),
            underline: r_def.underline.unwrap_or(base_style.underline),
            strike: r_def.strike.unwrap_or(base_style.strike),
            font_size: r_def.font_size.unwrap_or(default_font_size),
            color: r_def
                .color
                .clone()
                .unwrap_or_else(|| base_style.color.clone()),
            highlight: None,
            font_family: r_def
                .font_family
                .clone()
                .unwrap_or_else(|| default_font_family.clone()),
            east_asia_font_family: None,
            inline: None,
            ruby: None,
        };
        push_script_split_runs(&mut runs, &text, &st, r_def.east_asia_font.as_deref());
    }

    let heading_level = eff.outline_lvl.map(|l| l + 1).or_else(|| {
        style_id
            .as_deref()
            .and_then(|s| s.strip_prefix("Heading"))
            .and_then(|n| n.parse::<usize>().ok())
            .filter(|l| (1..=6).contains(l))
    });

    // Keep unused import check happy across editions.
    let _ = find_attr;

    DocxParagraph {
        kind: "paragraph",
        runs,
        heading_level,
        align: eff.align.unwrap_or_else(|| "left".to_string()),
        style_id,
        indent_left: eff.indent_left.or(list_indent).unwrap_or(0.0),
        first_line_indent: eff.first_line_indent,
        space_before: eff.space_before.unwrap_or(0.0),
        space_after: eff.space_after.unwrap_or(0.0),
        default_space_after: (!has_space_after).then_some(true),
        borders: eff.borders,
        list_marker,
        default_tab_stop_pt: 36.0,
        default_font_size,
        default_font_family,
        kinsoku: true,
    }
}
