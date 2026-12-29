//! DOCX paragraph, revision, AlternateContent parser (#3890, #3892).

use std::borrow::Cow;
use std::collections::HashMap;

use crate::docx::numbering::DocxNumbering;
use crate::docx::para_runs::parse_para_inline_runs;
use crate::docx::styles::{ParsedStyles, parse_ppr_style, resolve_style, w_attr};
use crate::docx::types::{DocxParagraph, DocxRunStyle};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::decode_entities_bounded;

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

pub(crate) fn direct_inline_children(xml: &str) -> Vec<(&'static str, &str)> {
    let mut out = Vec::new();
    let mut cursor = 0usize;
    while cursor < xml.len() {
        let Some(rel) = xml[cursor..].find('<') else {
            break;
        };
        let start = cursor + rel;
        if xml[start..].starts_with("</") || xml[start..].starts_with("<?") {
            cursor = xml[start..].find('>').map_or(xml.len(), |g| start + g + 1);
            continue;
        }
        if xml[start..].starts_with("<!--") {
            cursor = xml[start..]
                .find("-->")
                .map_or(xml.len(), |g| start + g + 3);
            continue;
        }
        let Some(gt) = xml[start..].find('>') else {
            break;
        };
        let head = &xml[start + 1..start + gt];
        let full = head
            .split(|c: char| c.is_ascii_whitespace() || c == '/')
            .next()
            .unwrap_or("");
        let local = full.rsplit(':').next().unwrap_or(full);
        let kind = match local {
            "r" => Some("r"),
            "br" => Some("br"),
            "tab" => Some("tab"),
            "fld" => Some("fld"),
            "f" => Some("f"),
            "AlternateContent" => Some("AlternateContent"),
            "bdo" => Some("bdo"),
            "hyperlink" => Some("hyperlink"),
            "bookmarkStart" => Some("bookmarkStart"),
            "ins" => Some("ins"),
            "oMath" => Some("oMath"),
            "ruby" => Some("ruby"),
            _ => None,
        };
        if head.ends_with('/') {
            if let Some(k) = kind {
                out.push((k, &xml[start..=start + gt]));
            }
            cursor = start + gt + 1;
            continue;
        }
        let open_pat = format!("<{full}");
        let close_pat = format!("</{full}>");
        let mut depth = 1usize;
        let mut scan = start + gt + 1;
        let mut end = xml.len();
        while depth > 0 && scan < xml.len() {
            let next_o = xml[scan..].find(&open_pat).map(|i| scan + i);
            let next_c = xml[scan..].find(&close_pat).map(|i| scan + i);
            match (next_o, next_c) {
                (Some(o), Some(c)) if o < c => {
                    let after = xml.as_bytes().get(o + open_pat.len()).copied();
                    if matches!(after, Some(b' ' | b'\t' | b'\r' | b'\n' | b'>' | b'/')) {
                        let o_gt = xml[o..].find('>').map_or(xml.len(), |g| o + g);
                        if !xml[o..o_gt].ends_with('/') {
                            depth += 1;
                        }
                        scan = o_gt + 1;
                    } else {
                        scan = o + open_pat.len();
                    }
                }
                (_, Some(c)) => {
                    depth -= 1;
                    if depth == 0 {
                        end = c + close_pat.len();
                        break;
                    }
                    scan = c + close_pat.len();
                }
                _ => break,
            }
        }
        if let Some(k) = kind {
            out.push((k, &xml[start..end]));
        }
        cursor = end;
    }
    out
}

pub(crate) fn extract_run_text(r_body: &str, budget: &mut usize) -> String {
    let mut text = String::new();
    for t_blk in find_tag_blocks(r_body, "t") {
        let raw = split_block(t_blk).1;
        text.push_str(&decode_entities_bounded(raw, budget).unwrap_or_else(|_| raw.to_string()));
    }
    text
}

pub(crate) fn parse_paragraph_xml(
    p_xml: &str,
    styles: &ParsedStyles,
    numbering: &mut DocxNumbering,
    run_count: &mut usize,
    max_runs: usize,
) -> DocxParagraph {
    let empty_rels = HashMap::new();
    parse_paragraph_xml_with_rels(p_xml, styles, numbering, &empty_rels, run_count, max_runs)
}

pub(crate) fn parse_paragraph_xml_with_rels(
    p_xml: &str,
    styles: &ParsedStyles,
    numbering: &mut DocxNumbering,
    rels: &HashMap<String, SheetRel>,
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
        highlight: eff.highlight.clone(),
        font_family: default_font_family.clone(),
        east_asia_font_family: None,
        page_field: None,
        inline: None,
        ruby: None,
        shading: eff.shading.clone(),
        shading_pattern: eff.shading_pattern.clone(),
        text_border: eff.text_border.clone(),
        direction_override: None,
        east_asian_layout: eff.east_asian_layout.clone(),
    };

    let runs = parse_para_inline_runs(p_body, &eff, &base_style, rels, run_count, max_runs);

    let heading_level = eff.outline_lvl.map(|l| l + 1).or_else(|| {
        style_id
            .as_deref()
            .and_then(|s| s.strip_prefix("Heading"))
            .and_then(|n| n.parse::<usize>().ok())
            .filter(|l| (1..=6).contains(l))
    });

    DocxParagraph {
        kind: "paragraph",
        runs,
        heading_level,
        align: eff.align.unwrap_or_else(|| "left".to_string()),
        style_id,
        indent_left: eff.indent_left.or(list_indent).unwrap_or(0.0),
        first_line_indent: eff.first_line_indent,
        tabs: None,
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
