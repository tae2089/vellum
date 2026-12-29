//! DOCX footnotes, endnotes, and comments XML parsers (#3892, #3713, #3417).

use std::collections::HashMap;

use crate::docx::finalize::join_paragraph_marks;
use crate::docx::numbering::DocxNumbering;
use crate::docx::para_text::extract_run_text;
use crate::docx::paragraphs::{DocxParaEnv, parse_paragraph_xml_full};
use crate::docx::styles::{ParsedStyles, w_attr};
use crate::docx::types::{DocxComment, DocxFootnote, DocxRun};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::decode_entities_bounded;

fn collect_note_text_plain(body: &str, decode_budget: &mut usize) -> String {
    let mut parts = Vec::new();
    for p_blk in find_tag_blocks(body, "p") {
        let mut line = String::new();
        for r_blk in find_tag_blocks(split_block(p_blk).1, "r") {
            line.push_str(&extract_run_text(split_block(r_blk).1, decode_budget));
        }
        let trimmed = line.trim();
        if !trimmed.is_empty() {
            parts.push(trimmed.to_string());
        }
    }
    parts.join("\n")
}

fn has_rich_runs(runs: &[DocxRun]) -> bool {
    runs.iter().any(|r| {
        r.hyperlink.is_some()
            || r.bookmarks.is_some()
            || r.style.bold
            || r.style.italic
            || r.style.underline
            || r.style.strike
            || r.style.color != "#111827"
            || r.style.highlight.is_some()
            || (r.style.font_size - 10.0).abs() > 0.01
    })
}

fn collect_note_styled(
    body: &str,
    styles: &ParsedStyles,
    rels: &HashMap<String, SheetRel>,
) -> (String, Option<Vec<DocxRun>>) {
    let mut numbering = DocxNumbering::default();
    let mut run_count = 0usize;
    let mut warnings = Vec::new();
    let mut paras = Vec::new();
    for p_blk in find_tag_blocks(body, "p") {
        let mut env = DocxParaEnv {
            styles,
            table_style: None,
            numbering: &mut numbering,
            rels,
            num_rels: None,
            existing_media: None,
            auto_space_pt: 14.0,
            run_count: &mut run_count,
            max_runs: 50_000,
            warnings: &mut warnings,
        };
        paras.push(parse_paragraph_xml_full(p_blk, &mut env));
    }
    let joined = join_paragraph_marks(paras);
    let mut chunks = Vec::new();
    let mut all_runs = Vec::new();
    let mut first = true;
    for p in joined {
        let text: String = p.runs.iter().map(|r| r.text.as_str()).collect();
        let trimmed = text.trim();
        if !trimmed.is_empty() {
            if !first && !all_runs.is_empty() {
                all_runs.push(DocxRun {
                    text: "\n".to_string(),
                    style: p.runs.first().map_or_default(|r| r.style.clone()),
                    hyperlink: None,
                    tooltip: None,
                    bookmarks: None,
                    footnote_ref_id: None,
                    endnote_ref_id: None,
                });
            }
            first = false;
            chunks.push(trimmed.to_string());
            all_runs.extend(p.runs);
        }
    }
    let rich = has_rich_runs(&all_runs).then_some(all_runs);
    (chunks.join("\n"), rich)
}

#[must_use]
#[allow(clippy::implicit_hasher)]
pub fn parse_notes_xml_with_rels(
    xml: &str,
    item_tag: &str,
    styles: &ParsedStyles,
    rels: &HashMap<String, SheetRel>,
) -> Vec<DocxFootnote> {
    let mut out = Vec::new();
    for blk in find_tag_blocks(xml, item_tag) {
        let (attrs, body) = split_block(blk);
        let Some(id) = w_attr(attrs, "id") else {
            continue;
        };
        if id == "0" || id == "-1" {
            continue;
        }
        let (text, runs) = collect_note_styled(body, styles, rels);
        if text.is_empty() {
            continue;
        }
        out.push(DocxFootnote {
            id: id.to_string(),
            text,
            label: None,
            runs,
        });
    }
    out
}

#[must_use]
pub fn parse_notes_xml_with_styles(
    xml: &str,
    item_tag: &str,
    styles: &ParsedStyles,
) -> Vec<DocxFootnote> {
    parse_notes_xml_with_rels(xml, item_tag, styles, &HashMap::new())
}

#[must_use]
pub fn parse_notes_xml(xml: &str, item_tag: &str) -> Vec<DocxFootnote> {
    parse_notes_xml_with_styles(xml, item_tag, &ParsedStyles::default())
}

#[must_use]
pub fn parse_comments_xml(xml: &str) -> Vec<DocxComment> {
    let mut out = Vec::new();
    let mut budget = 0usize;
    for blk in find_tag_blocks(xml, "comment") {
        let (attrs, body) = split_block(blk);
        let id = w_attr(attrs, "id").unwrap_or("0").to_string();
        let author_raw = w_attr(attrs, "author").unwrap_or("");
        let author = decode_entities_bounded(author_raw, &mut budget)
            .unwrap_or_else(|_| author_raw.to_string());
        let text = collect_note_text_plain(body, &mut budget);
        if text.is_empty() {
            continue;
        }
        out.push(DocxComment { id, author, text });
    }
    out
}
