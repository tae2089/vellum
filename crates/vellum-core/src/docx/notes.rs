//! DOCX footnotes, endnotes, and comments XML parsers (#3892, #3713, #3417, #3418).

use std::collections::HashMap;

use crate::docx::hansi::build_run_style;
use crate::docx::page_types::{NoteBlock, NoteRun};
use crate::docx::para_text::{extract_run_text, strip_deleted_revisions};
use crate::docx::sections::note_text::{Piece, note_pieces};
use crate::docx::style_props::DocxTextColor;
use crate::docx::styles::{ParsedStyles, parse_rpr_style, parse_toggle, resolve_style, w_attr};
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

fn note_run(piece: &Piece, rels: &HashMap<String, SheetRel>) -> NoteRun {
    let mut def = parse_rpr_style(&piece.rpr);
    def.font_size.get_or_insert(9.0);
    def.color
        .get_or_insert_with(|| DocxTextColor::Rgb("#475569".to_string()));
    let link = piece.link.as_deref().and_then(|id| {
        if id.starts_with('#') {
            Some(id.to_string())
        } else {
            rels.get(id).map(|rel| rel.target.clone())
        }
    });
    NoteRun {
        run: DocxRun {
            text: piece.text.clone(),
            style: build_run_style(&def, None, None),
            hyperlink: link,
            tooltip: None,
            bookmarks: None,
            footnote_ref_id: None,
            endnote_ref_id: None,
        },
        link_id: piece.link.clone(),
        page_field: piece.page_field.clone(),
    }
}

fn runs_of(xml: &str, rels: &HashMap<String, SheetRel>) -> Vec<NoteRun> {
    note_pieces(xml).iter().map(|p| note_run(p, rels)).collect()
}

fn separator(text: &str, rels: &HashMap<String, SheetRel>) -> NoteRun {
    let piece = Piece {
        text: text.to_string(),
        rpr: String::new(),
        link: None,
        page_field: None,
    };
    note_run(&piece, rels)
}

/// The width of every column in points, or equal shares when the grid does not say.
fn column_widths(table: &str, columns: usize) -> Vec<f64> {
    let grid: Vec<f64> = find_tag_blocks(table, "gridCol")
        .into_iter()
        .map(|col| {
            w_attr(split_block(col).0, "w")
                .and_then(|w| w.parse::<f64>().ok())
                .filter(|w| w.is_finite())
                .map_or(0.0, |w| w / 20.0)
        })
        .collect();
    if grid.len() >= columns && grid.iter().all(|w| *w > 0.0) {
        grid
    } else {
        vec![1.0; columns]
    }
}

/// The blocks of a note that holds a table, and the same runs in reading order.
fn note_grid(
    body: &str,
    rels: &HashMap<String, SheetRel>,
) -> Option<(Vec<NoteBlock>, Vec<NoteRun>)> {
    let tables = find_tag_blocks(body, "tbl");
    if tables.is_empty() {
        return None;
    }
    let mut blocks = Vec::new();
    let mut rest = body;
    let text = |xml: &str, blocks: &mut Vec<NoteBlock>| {
        let runs = runs_of(xml, rels);
        if !runs.is_empty() {
            blocks.push(NoteBlock::Text { runs });
        }
    };
    for table in tables {
        // Nested tables are part of the block around them.
        let Some(at) = rest.find(table) else { continue };
        text(&rest[..at], &mut blocks);
        let rows: Vec<Vec<Vec<NoteRun>>> = find_tag_blocks(split_block(table).1, "tr")
            .into_iter()
            .map(|row| {
                find_tag_blocks(split_block(row).1, "tc")
                    .into_iter()
                    .map(|cell| runs_of(split_block(cell).1, rels))
                    .collect()
            })
            .collect();
        let columns = rows.iter().map(Vec::len).max().unwrap_or(1).max(1);
        blocks.push(NoteBlock::Table {
            widths: column_widths(table, columns),
            rows,
        });
        rest = &rest[at + table.len()..];
    }
    text(rest, &mut blocks);
    let mut runs = Vec::new();
    for block in &blocks {
        if !runs.is_empty() {
            runs.push(separator("\n", rels));
        }
        match block {
            NoteBlock::Text { runs: own } => runs.extend(own.iter().cloned()),
            NoteBlock::Table { rows, .. } => {
                for (r, row) in rows.iter().enumerate() {
                    if r > 0 {
                        runs.push(separator("\n", rels));
                    }
                    for (c, cell) in row.iter().enumerate() {
                        if c > 0 {
                            runs.push(separator(" | ", rels));
                        }
                        runs.extend(cell.iter().cloned());
                    }
                }
            }
        }
    }
    Some((blocks, runs))
}

fn style_of(ppr: &str) -> Option<&str> {
    find_tag_blocks(ppr, "pStyle")
        .into_iter()
        .next()
        .and_then(|b| w_attr(split_block(b).0, "val"))
}

fn first_body<'a>(xml: &'a str, tag: &str) -> &'a str {
    find_tag_blocks(xml, tag)
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).1)
}

/// A paragraph whose mark is deleted or hidden, as it joins the next one: without its mark's
/// properties, its closing tag and the runs its style hides.
fn joined_paragraph(paragraph: &str, styles: &ParsedStyles) -> Option<String> {
    let ppr = find_tag_blocks(split_block(paragraph).1, "pPr")
        .into_iter()
        .next()?;
    let mark = first_body(split_block(ppr).1, "rPr");
    let style_hides = style_of(split_block(ppr).1)
        .is_some_and(|id| resolve_style(styles, Some(id)).vanish == Some(true));
    let deleted = !find_tag_blocks(mark, "del").is_empty();
    if !deleted && !parse_toggle(mark, "vanish").unwrap_or(style_hides) {
        return None;
    }
    // The mark goes first: removing its deletion would change `ppr`.
    let unmarked = paragraph.replacen(ppr, "", 1);
    let mut joined = strip_deleted_revisions(&unmarked).into_owned();
    if style_hides {
        for run in find_tag_blocks(paragraph, "r") {
            let props = first_body(split_block(run).1, "rPr");
            if parse_toggle(props, "vanish").unwrap_or(true) {
                joined = joined.replacen(run, "", 1);
            }
        }
    }
    joined.truncate(joined.rfind("</w:p>")?);
    Some(joined)
}

/// The note as it reads with its deletions applied (#3364, #3713).
fn final_view(body: &str, styles: &ParsedStyles) -> String {
    let mut view = String::new();
    let mut rest = body;
    for paragraph in find_tag_blocks(body, "p") {
        let Some(joined) = joined_paragraph(paragraph, styles) else {
            continue;
        };
        // Paragraphs inside one already replaced are skipped.
        let Some(at) = rest.find(paragraph) else {
            continue;
        };
        view.push_str(&rest[..at]);
        view.push_str(&joined);
        rest = &rest[at + paragraph.len()..];
    }
    view.push_str(rest);
    strip_deleted_revisions(&view).into_owned()
}

fn read_note(id: &str, body: &str, rels: &HashMap<String, SheetRel>) -> Option<DocxFootnote> {
    let table = note_grid(body, rels);
    let pieces = if table.is_some() {
        Vec::new()
    } else {
        note_pieces(body)
    };
    let text: String = match &table {
        Some((_, runs)) => runs.iter().map(|r| r.run.text.as_str()).collect(),
        None => pieces.iter().map(|p| p.text.as_str()).collect(),
    };
    let text = text.trim().to_string();
    if text.is_empty() {
        return None;
    }
    let (runs, grid) = if let Some((grid, runs)) = table {
        (Some(runs), Some(grid))
    } else {
        let styled = body.contains("<w:rPr")
            || pieces
                .iter()
                .any(|p| p.link.is_some() || p.page_field.is_some());
        let runs = styled.then(|| pieces.iter().map(|p| note_run(p, rels)).collect());
        (runs, None)
    };
    Some(DocxFootnote {
        id: id.to_string(),
        text,
        label: None,
        runs,
        grid,
    })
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
        // Separator notes have ids of zero and below.
        if id.parse::<i64>().is_ok_and(|n| n <= 0) {
            continue;
        }
        out.extend(read_note(id, &final_view(body, styles), rels));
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
