//! DOCX footnotes, endnotes, and comments XML parsers (#3892).

use crate::docx::paragraphs::extract_run_text;
use crate::docx::styles::w_attr;
use crate::docx::types::{DocxComment, DocxFootnote};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;

fn collect_note_text(body: &str, decode_budget: &mut usize) -> String {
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

#[must_use]
pub fn parse_notes_xml(xml: &str, item_tag: &str) -> Vec<DocxFootnote> {
    let mut out = Vec::new();
    let mut budget = 0usize;
    for blk in find_tag_blocks(xml, item_tag) {
        let (attrs, body) = split_block(blk);
        let Some(id) = w_attr(attrs, "id") else {
            continue;
        };
        if id == "0" || id == "-1" {
            continue;
        }
        let text = collect_note_text(body, &mut budget);
        if text.is_empty() {
            continue;
        }
        out.push(DocxFootnote {
            id: id.to_string(),
            text,
            label: None,
            runs: None,
        });
    }
    out
}

use crate::xml_stream::decode_entities_bounded;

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
        let text = collect_note_text(body, &mut budget);
        if text.is_empty() {
            continue;
        }
        out.push(DocxComment { id, author, text });
    }
    out
}
