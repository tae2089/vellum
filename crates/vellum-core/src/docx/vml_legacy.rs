//! DOCX legacy symbol decoding (`w:sym`), form fields (`w:ffData`), complex `HYPERLINK` fields,
//! and `w:altChunk` HTML/text expansion (#1468, #1702, #1704).

use std::collections::HashMap;

use crate::docx::styles::w_attr;
use crate::docx::types::{DocxBlock, DocxParagraph, DocxRun, DocxRunStyle};
use crate::pptx::ancestors::read_text_opt;
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xlsx::zip::{ZipEntryMeta, ZipReadBudget};
use crate::xml_stream::decode_entities_bounded;

/// Decodes a `<w:sym w:font="..." w:char="..."/>` element to a Unicode character (#1468).
#[must_use]
pub(crate) fn decode_w_sym(attrs: &str) -> Option<char> {
    let hex = w_attr(attrs, "char")?.trim();
    let code = u32::from_str_radix(hex, 16).ok()?;
    let font = w_attr(attrs, "font").unwrap_or("").to_ascii_lowercase();
    if font.contains("wingding") || (0xF000..=0xF0FF).contains(&code) {
        let low = code & 0xFF;
        let mapped = match low {
            0xFC | 0xFE => '✓',
            0xFB | 0xFD => '✗',
            0xA7 | 0x6E => '■',
            0xA8 => '□',
            0x6C => '●',
            0x9F | 0xA1 => '•',
            0xE0 => '→',
            0xDF => '←',
            0xE1 => '↑',
            0xE2 => '↓',
            0x2A => '✉',
            _ => return char::from_u32(low).filter(|c| !c.is_control()),
        };
        return Some(mapped);
    }
    char::from_u32(code)
}

pub(crate) fn parse_hyperlink_candidate(
    attrs: &str,
    rels: &HashMap<String, SheetRel>,
) -> Option<String> {
    let anchor = w_attr(attrs, "anchor");
    let rid = crate::xml_stream::find_attr(attrs, "r:id")
        .or_else(|| crate::xml_stream::find_attr(attrs, "id"));
    let ext = rid.and_then(|id| rels.get(id)).and_then(|r| {
        let t = r.target.strip_prefix("word/").unwrap_or(&r.target);
        let lower = t.to_ascii_lowercase();
        (lower.starts_with("http://")
            || lower.starts_with("https://")
            || lower.starts_with("mailto:"))
        .then(|| t.to_string())
    });
    match (ext, anchor) {
        (Some(e), Some(a)) => Some(format!("{}#{a}", e.split('#').next().unwrap_or(&e))),
        (Some(e), None) => Some(e),
        (None, Some(a)) => Some(format!("#{a}")),
        (None, None) => None,
    }
}

/// Parses a complex field `HYPERLINK` instruction (`HYPERLINK "url"` or `HYPERLINK \l "anchor"`).
#[must_use]
pub(crate) fn parse_hyperlink_instr(instr: &str) -> Option<String> {
    let trimmed = instr.trim();
    let rest = trimmed
        .strip_prefix("HYPERLINK")
        .or_else(|| trimmed.strip_prefix("hyperlink"))?;
    let rest = rest.trim();
    if let Some(after_l) = rest.strip_prefix("\\l") {
        let anchor = extract_quoted_or_token(after_l.trim())?;
        return Some(format!("#{anchor}"));
    }
    extract_quoted_or_token(rest)
}

fn extract_quoted_or_token(s: &str) -> Option<String> {
    if let Some(after_q) = s.strip_prefix('"') {
        let end = after_q.find('"')?;
        let val = &after_q[..end];
        return (!val.is_empty()).then(|| val.to_string());
    }
    let tok = s.split_whitespace().next()?;
    (!tok.is_empty()).then(|| tok.to_string())
}

/// Extracts display value for legacy `FORMCHECKBOX` or `FORMDROPDOWN` from `<w:ffData>` (#1702).
#[must_use]
pub(crate) fn extract_ff_data_text(ff_data_body: &str) -> Option<String> {
    if let Some(cb) = find_tag_blocks(ff_data_body, "checkBox").into_iter().next() {
        let cb_body = split_block(cb).1;
        let checked = find_tag_blocks(cb_body, "checked")
            .into_iter()
            .next()
            .or_else(|| find_tag_blocks(cb_body, "default").into_iter().next())
            .is_some_and(|b| !matches!(w_attr(split_block(b).0, "val"), Some("0" | "false")));
        return Some(if checked { "☑" } else { "☐" }.to_string());
    }
    if let Some(dd) = find_tag_blocks(ff_data_body, "ddList").into_iter().next() {
        let dd_body = split_block(dd).1;
        let idx = find_tag_blocks(dd_body, "result")
            .into_iter()
            .next()
            .and_then(|b| w_attr(split_block(b).0, "val")?.parse::<usize>().ok())
            .unwrap_or(0);
        let entries: Vec<&str> = find_tag_blocks(dd_body, "listEntry")
            .into_iter()
            .filter_map(|e| w_attr(split_block(e).0, "val"))
            .collect();
        if let Some(val) = entries.get(idx).or_else(|| entries.first()) {
            return Some((*val).to_string());
        }
    }
    None
}

fn strip_html_tag_block(src: &str, tag: &str) -> String {
    let lower = src.to_ascii_lowercase();
    let open = format!("<{tag}");
    let close = format!("</{tag}>");
    let mut out = String::with_capacity(src.len());
    let mut cursor = 0usize;
    while let Some(rel) = lower[cursor..].find(&open) {
        let start = cursor + rel;
        out.push_str(&src[cursor..start]);
        let Some(end_rel) = lower[start..].find(&close) else {
            return out;
        };
        cursor = start + end_rel + close.len();
    }
    out.push_str(&src[cursor..]);
    out
}

fn html_to_lines(html: &str) -> Vec<String> {
    let a = strip_html_tag_block(html, "script");
    let b = strip_html_tag_block(&a, "style");
    let mut out = String::with_capacity(b.len());
    let mut in_tag = false;
    for ch in b.chars() {
        match ch {
            '<' => {
                in_tag = true;
                out.push('\n');
            }
            '>' => in_tag = false,
            c if !in_tag => out.push(c),
            _ => {}
        }
    }
    let mut budget = 0usize;
    out.lines()
        .map(|l| {
            decode_entities_bounded(l.trim(), &mut budget).unwrap_or_else(|_| l.trim().to_string())
        })
        .filter(|l| !l.is_empty())
        .collect()
}

fn make_plain_para(text: String) -> DocxBlock {
    DocxBlock::Paragraph(DocxParagraph {
        kind: "paragraph",
        runs: vec![DocxRun {
            text,
            style: DocxRunStyle::default(),
            hyperlink: None,
            tooltip: None,
            bookmarks: None,
            footnote_ref_id: None,
            endnote_ref_id: None,
        }],
        heading_level: None,
        align: "left".to_string(),
        style_id: None,
        indent_left: 0.0,
        indent_right: None,
        first_line_indent: None,
        tabs: None,
        space_before: 0.0,
        space_after: 0.0,
        default_space_after: Some(true),
        line_spacing: None,
        keep_next: None,
        keep_lines: None,
        contextual_spacing: None,
        page_break_before: None,
        drop_cap: None,
        frame: None,
        shading: None,
        shading_pattern: None,
        borders: None,
        list_marker: None,
        list_marker_style: None,
        list_marker_image: None,
        hidden_mark: None,
        deleted_mark: None,
        default_tab_stop_pt: 36.0,
        default_font_size: 10.0,
        default_font_family: "sans-serif".to_string(),
        kinsoku: true,
        word_wrap: None,
        widow_control: None,
    })
}

/// Expands `<w:altChunk r:id="..."/>` HTML/text parts into paragraphs, warning on others (#1704).
pub(crate) fn expand_alt_chunk(
    blk: &str,
    rels: &HashMap<String, SheetRel>,
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    budget: &mut ZipReadBudget,
    warnings: &mut Vec<String>,
) -> Vec<DocxBlock> {
    let attrs = split_block(blk).0;
    let Some(rid) = w_attr(attrs, "id").or_else(|| crate::xml_stream::find_attr(attrs, "r:id"))
    else {
        return Vec::new();
    };
    let Some(rel) = rels.get(rid).filter(|r| !r.is_external) else {
        return Vec::new();
    };
    let target = rel.target.trim_start_matches('/');
    let base = target.rsplit('/').next().unwrap_or(target);
    let lower = target.to_ascii_lowercase();
    let ext = std::path::Path::new(&lower)
        .extension()
        .and_then(std::ffi::OsStr::to_str);
    if matches!(ext, Some("html" | "htm")) {
        return read_text_opt(bytes, entries, target, budget).map_or_else(Vec::new, |s| {
            html_to_lines(&s).into_iter().map(make_plain_para).collect()
        });
    }
    if ext == Some("txt") {
        return read_text_opt(bytes, entries, target, budget).map_or_else(Vec::new, |s| {
            s.lines()
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .map(|l| make_plain_para(l.to_string()))
                .collect()
        });
    }
    let msg = format!("Unsupported DOCX altChunk ({base}) omitted.");
    if !warnings.contains(&msg) {
        warnings.push(msg);
    }
    Vec::new()
}
