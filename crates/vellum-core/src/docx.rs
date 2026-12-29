//! Full Rust DOCX document parser: ZIP -> styles, numbering, revisions, paragraphs (#3890).

pub mod header_table;
pub mod media;
pub mod notes;
pub mod numbering;
pub mod para_runs;
pub mod paragraphs;
pub mod run_effects;
pub mod sections;
pub mod styles;
pub mod table_types;
pub mod tables;
pub mod types;

use std::collections::BTreeMap;

use serde::Serialize;

use crate::docx::media::{collect_media_paths_from_runs, extract_para_chart};
use crate::docx::notes::{parse_comments_xml, parse_notes_xml};
use crate::docx::numbering::parse_numbering_xml;
use crate::docx::paragraphs::{DOCX_MAX_RUNS, parse_paragraph_xml_with_rels};
use crate::docx::sections::parse_sect_pr_full;
use crate::docx::styles::{parse_styles_xml, w_attr};
use crate::docx::tables::parse_table_xml;
use crate::docx::types::{
    DocxBlock, DocxDocumentModel, DocxPageBreak, DocxPageSetup, DocxParseError, DocxParseOptions,
    DocxSectionBreak,
};
use crate::pptx::ancestors::{find_entry, read_text_opt};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::parse_sheet_rels;
use crate::xlsx::media::collect_unrenderable_media_warnings;
use crate::xlsx::zip::{
    ZIP_MAX_TOTAL_BYTES, ZipReadBudget, list_zip_entries, read_zip_entry_bytes,
};

const MAGIC_VDW1: [u8; 4] = *b"VDW1";

pub(crate) fn direct_body_blocks(xml: &str) -> Vec<(&'static str, &str)> {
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
        let full_name = head
            .split(|c: char| c.is_ascii_whitespace() || c == '/')
            .next()
            .unwrap_or("");
        let local = full_name.rsplit(':').next().unwrap_or(full_name);
        if head.ends_with('/') {
            if matches!(local, "p" | "sectPr") {
                out.push((
                    if local == "p" { "p" } else { "sectPr" },
                    &xml[start..=start + gt],
                ));
            }
            cursor = start + gt + 1;
            continue;
        }
        let open_pat = format!("<{full_name}");
        let close_pat = format!("</{full_name}>");
        let mut depth = 1usize;
        let mut scan = start + gt + 1;
        let mut end = xml.len();
        while depth > 0 && scan < xml.len() {
            let next_open = xml[scan..].find(&open_pat).map(|i| scan + i);
            let next_close = xml[scan..].find(&close_pat).map(|i| scan + i);
            match (next_open, next_close) {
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
        let kind = match local {
            "p" => Some("p"),
            "tbl" => Some("tbl"),
            "sectPr" => Some("sectPr"),
            _ => None,
        };
        if let Some(k) = kind {
            out.push((k, &xml[start..end]));
        }
        cursor = end;
    }
    out
}

/// Parses raw `.docx` bytes into `DocxDocumentModel` (#3890).
#[allow(clippy::too_many_lines)]
pub fn parse_docx_archive(
    bytes: &[u8],
    file_name: &str,
    options: &DocxParseOptions,
) -> Result<DocxDocumentModel, DocxParseError> {
    let entries =
        list_zip_entries(bytes).map_err(|e| DocxParseError::document_open_failed(e.message))?;
    let mut budget = ZipReadBudget::new(ZIP_MAX_TOTAL_BYTES);
    let doc_xml =
        read_text_opt(bytes, &entries, "word/document.xml", &mut budget).ok_or_else(|| {
            DocxParseError::document_open_failed("Missing word/document.xml in DOCX archive.")
        })?;
    let doc_rels = read_text_opt(bytes, &entries, "word/_rels/document.xml.rels", &mut budget)
        .map_or_default(|r| parse_sheet_rels(&r, "word"));
    let styles_xml = read_text_opt(bytes, &entries, "word/styles.xml", &mut budget);
    let styles = styles_xml
        .as_deref()
        .map_or_else(Default::default, parse_styles_xml);
    let numbering_xml = read_text_opt(bytes, &entries, "word/numbering.xml", &mut budget);
    let mut numbering = numbering_xml
        .as_deref()
        .map_or_else(Default::default, parse_numbering_xml);

    let body_xml = find_tag_blocks(&doc_xml, "body")
        .into_iter()
        .next()
        .map_or(doc_xml.as_str(), |b| split_block(b).1);

    let max_runs = options.max_runs.unwrap_or(DOCX_MAX_RUNS);
    let mut run_count = 0usize;
    let mut blocks = Vec::new();
    let mut media_paths = Vec::new();
    let mut first_page_setup: Option<DocxPageSetup> = None;
    let mut last_page_setup: Option<DocxPageSetup> = None;

    for (kind, blk) in direct_body_blocks(body_xml) {
        if kind == "p" {
            if let Some(chart) = extract_para_chart(blk, &doc_rels, bytes, &entries, &mut budget) {
                blocks.push(DocxBlock::Chart(chart));
                continue;
            }
            let p = parse_paragraph_xml_with_rels(
                blk,
                &styles,
                &mut numbering,
                &doc_rels,
                &mut run_count,
                max_runs,
            );
            collect_media_paths_from_runs(&p.runs, &mut media_paths);
            let has_page_break = find_tag_blocks(split_block(blk).1, "br")
                .into_iter()
                .any(|b| w_attr(split_block(b).0, "type") == Some("page"));
            if !has_page_break
                && p.runs.len() == 1
                && p.runs[0].text.is_empty()
                && let Some(img) = p.runs[0].style.inline.clone()
            {
                blocks.push(DocxBlock::Image(img));
            } else if !p.runs.is_empty() || !has_page_break {
                blocks.push(DocxBlock::Paragraph(p));
            }
            if has_page_break {
                blocks.push(DocxBlock::PageBreak(DocxPageBreak { kind: "pageBreak" }));
            }
            if let Some(ppr) = find_tag_blocks(split_block(blk).1, "pPr")
                .into_iter()
                .next()
                && let Some(sect_pr) = find_tag_blocks(split_block(ppr).1, "sectPr")
                    .into_iter()
                    .next()
            {
                let ps = parse_sect_pr_full(
                    sect_pr,
                    bytes,
                    &entries,
                    &doc_rels,
                    &styles,
                    &mut budget,
                    last_page_setup.as_ref(),
                );
                if first_page_setup.is_none() {
                    first_page_setup = Some(ps.clone());
                }
                last_page_setup = Some(ps.clone());
                blocks.push(DocxBlock::SectionBreak(DocxSectionBreak {
                    kind: "sectionBreak",
                    page_setup: ps,
                }));
            }
        } else if kind == "tbl" {
            let t = parse_table_xml(blk, &styles, &mut numbering, &mut run_count, max_runs, 0);
            blocks.push(DocxBlock::Table(Box::new(t)));
        } else if kind == "sectPr" {
            let ps = parse_sect_pr_full(
                blk,
                bytes,
                &entries,
                &doc_rels,
                &styles,
                &mut budget,
                last_page_setup.as_ref(),
            );
            if first_page_setup.is_none() {
                first_page_setup = Some(ps.clone());
            } else {
                // Patch the immediately preceding sectionBreak with the trailing sectPr.
                if let Some(DocxBlock::SectionBreak(sb)) = blocks
                    .iter_mut()
                    .rev()
                    .find(|b| matches!(b, DocxBlock::SectionBreak(_)))
                {
                    sb.page_setup = ps.clone();
                }
            }
            last_page_setup = Some(ps);
        }
    }

    let page_setup = first_page_setup.unwrap_or_default();
    let header_text = page_setup.headers.default_text.clone();
    let footer_text = page_setup.footers.default_text.clone();
    let headers = page_setup.headers.clone();
    let footers = page_setup.footers.clone();

    let footnotes = read_text_opt(bytes, &entries, "word/footnotes.xml", &mut budget)
        .map(|xml| parse_notes_xml(&xml, "footnote"))
        .filter(|v| !v.is_empty());
    let endnotes = read_text_opt(bytes, &entries, "word/endnotes.xml", &mut budget)
        .map(|xml| parse_notes_xml(&xml, "endnote"))
        .filter(|v| !v.is_empty());
    let comments = read_text_opt(bytes, &entries, "word/comments.xml", &mut budget)
        .map_or_else(Vec::new, |xml| parse_comments_xml(&xml));
    let settings_xml = read_text_opt(bytes, &entries, "word/settings.xml", &mut budget);
    let page_background = settings_xml.as_deref().and_then(|s_xml| {
        let show = find_tag_blocks(s_xml, "displayBackgroundShape")
            .into_iter()
            .next()
            .is_some_and(|b| {
                !matches!(w_attr(split_block(b).0, "val"), Some("0" | "false" | "off"))
            });
        if !show {
            return None;
        }
        let bg = find_tag_blocks(&doc_xml, "background").into_iter().next()?;
        w_attr(split_block(bg).0, "color")
            .filter(|c| c.len() == 6 && c.bytes().all(|b| b.is_ascii_hexdigit()))
            .map(|c| format!("#{c}"))
    });

    let mut media = BTreeMap::new();
    for path in &media_paths {
        if let Some(entry) = find_entry(&entries, path)
            && !media.contains_key(&entry.name)
            && let Ok(data) = read_zip_entry_bytes(bytes, entry, &mut budget)
        {
            media.insert(entry.name.clone(), data);
        }
    }
    let media_paths_lower: Vec<String> =
        media_paths.iter().map(|p| p.to_ascii_lowercase()).collect();
    let mut warnings = Vec::new();
    collect_unrenderable_media_warnings(&media_paths_lower, &media, &mut warnings);

    let title = file_name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(file_name)
        .to_string();

    Ok(DocxDocumentModel {
        title,
        add_paragraph_spacing: false,
        page_setup,
        page_background,
        blocks,
        header_text,
        footer_text,
        headers,
        footers,
        media,
        comments,
        footnotes,
        endnotes,
        warnings: (!warnings.is_empty()).then_some(warnings),
        parser_path: "wasm",
    })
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

/// Encodes a DOCX archive into a compact `VDW1` binary frame:
/// `b"VDW1" + u32 meta_len + json (+ optional trailing media bytes)`.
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
