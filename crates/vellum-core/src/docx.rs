//! Full Rust DOCX document parser: ZIP -> styles, numbering, revisions, paragraphs (#3890).

pub mod numbering;
pub mod paragraphs;
pub mod styles;
pub mod tables;
pub mod types;

use std::collections::BTreeMap;

use serde::Serialize;

use crate::docx::numbering::parse_numbering_xml;
use crate::docx::paragraphs::{DOCX_MAX_RUNS, parse_paragraph_xml};
use crate::docx::styles::{parse_styles_xml, twips_pt};
use crate::docx::tables::parse_table_xml;
use crate::docx::types::{
    DocxBlock, DocxDocumentModel, DocxHeaderFooterSet, DocxPageSetup, DocxParseError,
    DocxParseOptions,
};
use crate::pptx::ancestors::read_text_opt;
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::zip::{ZIP_MAX_TOTAL_BYTES, ZipReadBudget, list_zip_entries};

const MAGIC_VDW1: [u8; 4] = *b"VDW1";

pub(crate) fn parse_sect_pr(sect_pr_xml: &str) -> DocxPageSetup {
    let mut ps = DocxPageSetup::default();
    if let Some(pg_sz) = find_tag_blocks(sect_pr_xml, "pgSz").into_iter().next() {
        let a = split_block(pg_sz).0;
        if let Some(w) = twips_pt(a, "w") {
            ps.width_pt = w;
        }
        if let Some(h) = twips_pt(a, "h") {
            ps.height_pt = h;
        }
    }
    if let Some(pg_mar) = find_tag_blocks(sect_pr_xml, "pgMar").into_iter().next() {
        let a = split_block(pg_mar).0;
        if let Some(v) = twips_pt(a, "top") {
            ps.margin_top = v;
        }
        if let Some(v) = twips_pt(a, "right") {
            ps.margin_right = v;
        }
        if let Some(v) = twips_pt(a, "bottom") {
            ps.margin_bottom = v;
        }
        if let Some(v) = twips_pt(a, "left") {
            ps.margin_left = v;
        }
    }
    ps
}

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
    let mut page_setup = DocxPageSetup::default();

    for (kind, blk) in direct_body_blocks(body_xml) {
        if kind == "p" {
            let p = parse_paragraph_xml(blk, &styles, &mut numbering, &mut run_count, max_runs);
            blocks.push(DocxBlock::Paragraph(p));
        } else if kind == "tbl" {
            let t = parse_table_xml(blk, &styles, &mut numbering, &mut run_count, max_runs, 0);
            blocks.push(DocxBlock::Table(Box::new(t)));
        } else if kind == "sectPr" {
            page_setup = parse_sect_pr(blk);
        }
    }

    let title = file_name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(file_name)
        .to_string();

    Ok(DocxDocumentModel {
        title,
        add_paragraph_spacing: false,
        page_setup,
        blocks,
        header_text: String::new(),
        footer_text: String::new(),
        headers: DocxHeaderFooterSet::default(),
        footers: DocxHeaderFooterSet::default(),
        media: BTreeMap::new(),
        comments: Vec::new(),
        footnotes: None,
        endnotes: None,
        warnings: None,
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
