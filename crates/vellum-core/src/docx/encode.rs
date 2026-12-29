//! DOCX `VDW1` binary / JSON frame encoder and unpainted textbox-table flattener (#3890).

use std::collections::{BTreeMap, HashMap};

use serde::Serialize;

use crate::docx::finalize::direct_body_blocks;
use crate::docx::numbering::DocxNumbering;
use crate::docx::paragraphs::{DocxParaEnv, parse_paragraph_xml_full};
use crate::docx::parse_docx_archive;
use crate::docx::styles::{ParsedStyles, w_attr};
use crate::docx::tables::{TableParseEnv, parse_table_xml_full};
use crate::docx::types::{
    DocxBlock, DocxDocumentModel, DocxPageSetup, DocxParagraph, DocxParseError, DocxParseOptions,
    DocxSectionBreak,
};
use crate::pptx::ancestors::find_entry;
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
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
pub(crate) fn flatten_textbox_blocks(
    blk: &str,
    p: DocxParagraph,
    styles: &ParsedStyles,
    numbering: &mut DocxNumbering,
    doc_rels: &HashMap<String, SheetRel>,
    num_rels: Option<&HashMap<String, SheetRel>>,
    existing_media: &[String],
    auto_space_pt: f64,
    run_count: &mut usize,
    max_runs: usize,
    warnings: &mut Vec<String>,
    media_paths: &mut Vec<String>,
    blocks: &mut Vec<DocxBlock>,
) -> Result<(), DocxParseError> {
    if !p.runs.is_empty() {
        blocks.push(DocxBlock::Paragraph(p));
    }
    if let Some(txbx) = find_tag_blocks(blk, "txbxContent").into_iter().next() {
        for (tk, tb) in direct_body_blocks(split_block(txbx).1) {
            if tk == "p" {
                let mut p_env = DocxParaEnv {
                    styles,
                    table_style: None,
                    numbering,
                    rels: doc_rels,
                    num_rels,
                    existing_media: Some(existing_media),
                    auto_space_pt,
                    run_count,
                    max_runs,
                    warnings,
                };
                blocks.push(DocxBlock::Paragraph(parse_paragraph_xml_full(
                    tb, &mut p_env,
                )));
            } else if tk == "tbl" {
                let mut t_env = TableParseEnv {
                    styles,
                    numbering,
                    rels: doc_rels,
                    num_rels,
                    existing_media: Some(existing_media),
                    auto_space_pt,
                    run_count,
                    max_runs,
                    warnings,
                    media_paths,
                };
                blocks.push(DocxBlock::Table(Box::new(parse_table_xml_full(
                    tb, &mut t_env, 0,
                )?)));
            }
        }
    }
    Ok(())
}

pub(crate) fn collect_media_and_warnings(
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    media_paths: &[String],
    numbering_warnings: Vec<String>,
    missing_pic_bullet: bool,
    budget: &mut ZipReadBudget,
    warnings: &mut Vec<String>,
) -> BTreeMap<String, Vec<u8>> {
    let mut media = BTreeMap::new();
    for path in media_paths {
        if let Some(entry) = find_entry(entries, path)
            && !media.contains_key(&entry.name)
            && let Ok(data) = read_zip_entry_bytes(bytes, entry, budget)
        {
            media.insert(entry.name.clone(), data);
        }
    }
    let media_paths_lower: Vec<String> =
        media_paths.iter().map(|p| p.to_ascii_lowercase()).collect();
    for w in numbering_warnings {
        if !warnings.contains(&w) {
            warnings.push(w);
        }
    }
    if missing_pic_bullet {
        let msg =
            "DOCX picture bullets are not supported and are shown as ordinary bullets.".to_string();
        if !warnings.contains(&msg) {
            warnings.push(msg);
        }
    }
    collect_unrenderable_media_warnings(&media_paths_lower, &media, warnings);
    media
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
