//! DOCX `VDW1` binary / JSON frame encoder and unpainted textbox-table flattener (#3890).

use std::collections::BTreeMap;

use serde::Serialize;

use crate::docx::inline_types::DocxInlineMedia;
use crate::docx::numbering::DocxNumbering;
use crate::docx::parse_docx_archive;
use crate::docx::styles::w_attr;
use crate::docx::table_types::DocxCellMediaBlock;
use crate::docx::types::{
    DocxBlock, DocxDocumentModel, DocxPageSetup, DocxParagraph, DocxParseError, DocxParseOptions,
    DocxSectionBreak,
};
use crate::pptx::ancestors::find_entry;
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::media::collect_unrenderable_media_warnings;
use crate::xlsx::zip::{ZipEntryMeta, ZipReadBudget, read_zip_entry_bytes};

const MAGIC_VDW1: [u8; 4] = *b"VDW1";

pub(crate) fn section_type_of(sect_pr: &str) -> (Option<String>, Option<bool>) {
    let st = find_tag_blocks(sect_pr, "type")
        .into_iter()
        .next()
        .and_then(|b| w_attr(split_block(b).0, "val").map(str::to_string));
    let cont = (st.as_deref() == Some("continuous")).then_some(true);
    (st, cont)
}

pub(crate) fn apply_sect_pr(
    sect_pr: &str,
    ps: DocxPageSetup,
    push_break: bool,
    first_page_setup: &mut Option<DocxPageSetup>,
    last_page_setup: &mut Option<DocxPageSetup>,
    blocks: &mut Vec<DocxBlock>,
) {
    let (section_type, continuous) = section_type_of(sect_pr);
    if first_page_setup.is_none() {
        *first_page_setup = Some(ps.clone());
    } else if let Some(DocxBlock::SectionBreak(sb)) = blocks
        .iter_mut()
        .rev()
        .find(|b| matches!(b, DocxBlock::SectionBreak(_)))
    {
        // OOXML attaches a section's properties to the sectPr that ENDS that section.
        sb.page_setup = ps.clone();
        if push_break || continuous.is_some() {
            sb.continuous = continuous;
        }
        if push_break || section_type.is_some() {
            sb.section_type.clone_from(&section_type);
        }
    }
    *last_page_setup = Some(ps.clone());
    if push_break {
        blocks.push(DocxBlock::SectionBreak(DocxSectionBreak {
            kind: "sectionBreak",
            page_setup: ps,
            continuous,
            section_type,
        }));
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn collect_media_and_warnings(
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    media_paths: &[String],
    blocks: &[DocxBlock],
    numbering: DocxNumbering,
    budget: &mut ZipReadBudget,
    warnings: &mut Vec<String>,
    defer_media: bool,
) -> Result<BTreeMap<String, Vec<u8>>, DocxParseError> {
    let mut media = BTreeMap::new();
    if !defer_media {
        // Every picture part is kept, pointed at by the body or not (headers, text boxes, notes).
        // Going over the read limits fails the document, as for any other part.
        for entry in entries {
            if entry.name.to_ascii_lowercase().starts_with("word/media/") {
                let data = read_zip_entry_bytes(bytes, entry, budget)
                    .map_err(|e| DocxParseError::document_open_failed(e.message))?;
                media.insert(entry.name.clone(), data);
            }
        }
        for path in media_paths {
            if let Some(entry) = find_entry(entries, path)
                && !media.contains_key(&entry.name)
                && let Ok(data) = read_zip_entry_bytes(bytes, entry, budget)
            {
                media.insert(entry.name.clone(), data);
            }
        }
    }
    for w in numbering.warnings {
        if !warnings.contains(&w) {
            warnings.push(w);
        }
    }
    if numbering.missing_pic_bullet {
        let msg =
            "DOCX picture bullets are not supported and are shown as ordinary bullets.".to_string();
        if !warnings.contains(&msg) {
            warnings.push(msg);
        }
    }
    if !defer_media {
        let mut shown = Vec::new();
        block_image_paths(blocks, &mut shown);
        collect_unrenderable_media_warnings(&shown, &media, warnings);
    }
    Ok(media)
}

/// The pictures the body shows, in order and lower-cased; text boxes and nested tables are
/// not looked into, as before.
fn block_image_paths(blocks: &[DocxBlock], out: &mut Vec<String>) {
    for block in blocks {
        match block {
            DocxBlock::Image(image) => out.push(image.media_path.to_ascii_lowercase()),
            DocxBlock::Paragraph(paragraph) => paragraph_image_paths(paragraph, out),
            DocxBlock::Table(table) => {
                for cell in table.rows.iter().flatten() {
                    for media in cell.media.iter().flatten() {
                        if let DocxCellMediaBlock::Image(image) = &media.block {
                            out.push(image.media_path.to_ascii_lowercase());
                        }
                    }
                    for paragraph in &cell.paragraphs {
                        paragraph_image_paths(paragraph, out);
                    }
                }
            }
            _ => {}
        }
    }
}

fn paragraph_image_paths(paragraph: &DocxParagraph, out: &mut Vec<String>) {
    for run in &paragraph.runs {
        if let Some(DocxInlineMedia::Image(image)) = &run.style.inline {
            out.push(image.media_path.to_ascii_lowercase());
        }
    }
}

#[derive(Serialize)]
struct DocxOkEnvelope<'a> {
    ok: bool,
    document: &'a DocxDocumentModel,
}

#[derive(Serialize)]
struct DocxErrEnvelope<'a> {
    ok: bool,
    code: &'static str,
    message: &'a str,
}

#[must_use]
pub fn parse_docx_archive_json(
    bytes: &[u8],
    file_name: &str,
    options: &DocxParseOptions,
) -> String {
    match parse_docx_archive(bytes, file_name, options) {
        Ok(document) => serde_json::to_string(&DocxOkEnvelope {
            ok: true,
            document: &document,
        })
        .unwrap_or_default(),
        Err(err) => serde_json::to_string(&DocxErrEnvelope {
            ok: false,
            code: err.code,
            message: &err.message,
        })
        .unwrap_or_default(),
    }
}

#[must_use]
pub fn parse_docx_archive_binary(
    bytes: &[u8],
    file_name: &str,
    options: &DocxParseOptions,
) -> Vec<u8> {
    let (json, media) = match parse_docx_archive(bytes, file_name, options) {
        Ok(document) => {
            let json = serde_json::to_string(&DocxOkEnvelope {
                ok: true,
                document: &document,
            })
            .unwrap_or_default();
            (json, document.media)
        }
        Err(err) => {
            let json = serde_json::to_string(&DocxErrEnvelope {
                ok: false,
                code: err.code,
                message: &err.message,
            })
            .unwrap_or_default();
            (json, BTreeMap::new())
        }
    };
    let meta = json.as_bytes();
    let meta_len = u32::try_from(meta.len()).unwrap_or(0);
    let media_bytes: usize = media.iter().map(|(k, v)| 8 + k.len() + v.len()).sum();
    let mut out = Vec::with_capacity(8 + meta.len() + 4 + media_bytes);
    out.extend_from_slice(&MAGIC_VDW1);
    out.extend_from_slice(&meta_len.to_le_bytes());
    out.extend_from_slice(meta);
    if !media.is_empty() {
        out.extend_from_slice(&u32::try_from(media.len()).unwrap_or(0).to_le_bytes());
        for (path, data) in &media {
            out.extend_from_slice(&u32::try_from(path.len()).unwrap_or(0).to_le_bytes());
            out.extend_from_slice(path.as_bytes());
            out.extend_from_slice(&u32::try_from(data.len()).unwrap_or(0).to_le_bytes());
            out.extend_from_slice(data);
        }
    }
    out
}
