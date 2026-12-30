//! Full Rust DOCX document parser: ZIP -> styles, numbering, revisions, paragraphs (#3890).

pub mod encode;
pub mod finalize;
pub mod hansi;
pub mod header_table;
pub mod inline_types;
pub mod math;
pub mod media;
pub mod note_labels;
pub mod notes;
pub mod numbering;
pub mod numbering_fmt;
pub mod page_types;
pub mod para_text;
pub mod paragraphs;
pub mod run_effects;
pub mod sections;
pub mod shape_groups;
pub mod shape_textbox;
pub mod shapes;
pub mod style_props;
pub mod styles;
pub mod table_borders;
pub mod table_types;
pub mod tables;
pub mod theme;
pub mod types;
pub mod vml_legacy;

pub use crate::docx::encode::{parse_docx_archive_binary, parse_docx_archive_json};
pub(crate) use crate::docx::finalize::direct_body_blocks;
use crate::docx::finalize::finalize_docx_blocks;
use crate::docx::media::read_charts;
use crate::docx::note_labels::resolve_note_labels;
use crate::docx::notes::{parse_comments_xml, parse_notes_xml_with_rels};
use crate::docx::numbering::parse_numbering_xml;
use crate::docx::paragraphs::{
    DOCX_MAX_RUNS, DocxParaEnv, open_table_boxes, parse_paragraph_blocks, strip_alternate_content,
};
use crate::docx::sections::settings::{apply_even_and_odd, default_tab_stop_pt};
use crate::docx::sections::{parse_page_background, parse_sect_pr_full};
use crate::docx::styles::parse_styles_xml;
use crate::docx::tables::{TableParseEnv, parse_table_xml_full};
use crate::docx::theme::{apply_docx_theme, parse_docx_theme};
use crate::docx::types::{
    DocxBlock, DocxDocumentModel, DocxPageSetup, DocxParseError, DocxParseOptions,
};
use crate::docx::vml_legacy::expand_alt_chunks_xml;
use crate::pptx::ancestors::{part_rels_path, read_text_opt};
use crate::pptx::theme::{parse_theme_xml, split_block};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::{SheetRel, parse_sheet_rels};
use crate::xlsx::zip::{ZIP_MAX_TOTAL_BYTES, ZipReadBudget, list_zip_entries};
use crate::xml_stream::attr_value;
use std::collections::HashMap;

const MAX_RUN_FALLBACK: usize = DOCX_MAX_RUNS;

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
    let root_rels = read_text_opt(bytes, &entries, "_rels/.rels", &mut budget)
        .map_or_default(|r| parse_sheet_rels(&r, ""));
    let doc_path = root_rels
        .values()
        .find(|rel| {
            !rel.is_external
                && (rel.rel_type.ends_with("/officeDocument")
                    || rel.target.to_ascii_lowercase().starts_with("word/document"))
        })
        .map_or_else(
            || "word/document.xml".to_string(),
            |rel| rel.target.trim_start_matches('/').to_string(),
        );
    let doc_xml_raw = read_text_opt(bytes, &entries, &doc_path, &mut budget).ok_or_else(|| {
        DocxParseError::document_open_failed("Missing word/document.xml in DOCX archive.")
    })?;
    let (doc_dir, doc_rels_path) = part_rels_path(&doc_path);
    let doc_rels = read_text_opt(bytes, &entries, &doc_rels_path, &mut budget)
        .map_or_default(|r| parse_sheet_rels(&r, &doc_dir));
    let theme_path = doc_rels
        .values()
        .find(|rel| !rel.is_external && rel.rel_type.ends_with("/theme"))
        .map_or_else(
            || "word/theme/theme1.xml".to_string(),
            |rel| rel.target.trim_start_matches('/').to_string(),
        );
    let theme_xml = read_text_opt(bytes, &entries, &theme_path, &mut budget);
    let theme = theme_xml.as_deref().map(parse_docx_theme);
    let apply_theme = |xml: String| match &theme {
        Some(t) => apply_docx_theme(&xml, t),
        None => xml,
    };
    let doc_xml = apply_theme(doc_xml_raw);
    let rel_or = |suffix: &str, fallback: &str| {
        doc_rels
            .values()
            .find(|rel| !rel.is_external && rel.rel_type.ends_with(suffix))
            .map_or_else(
                || fallback.to_string(),
                |rel| rel.target.trim_start_matches('/').to_string(),
            )
    };
    let styles_path = rel_or("/styles", "word/styles.xml");
    let styles_xml = read_text_opt(bytes, &entries, &styles_path, &mut budget).map(apply_theme);
    let mut styles = styles_xml
        .as_deref()
        .map_or_else(Default::default, parse_styles_xml);
    let numbering_path = rel_or("/numbering", "word/numbering.xml");
    let numbering_xml =
        read_text_opt(bytes, &entries, &numbering_path, &mut budget).map(apply_theme);
    let mut numbering = numbering_xml
        .as_deref()
        .map_or_else(Default::default, parse_numbering_xml);
    let (num_dir, num_rels_path) = part_rels_path(&numbering_path);
    let num_rels = read_text_opt(bytes, &entries, &num_rels_path, &mut budget)
        .map(|r| parse_sheet_rels(&r, &num_dir));
    let existing_media: Vec<String> = entries
        .iter()
        .map(|e| e.name.trim_start_matches('/').to_string())
        .collect();
    let settings_path = rel_or("/settings", "word/settings.xml");
    let settings_xml = read_text_opt(bytes, &entries, &settings_path, &mut budget);
    styles.shape_theme = theme_xml.as_deref().map(parse_theme_xml);
    styles.default_tab_stop_pt = Some(default_tab_stop_pt(settings_xml.as_deref()));
    let legacy_auto_space = settings_xml
        .as_deref()
        .is_some_and(|s| s.contains("doNotUseHTMLParagraphAutoSpacing"));
    let auto_space_pt = if legacy_auto_space { 5.0 } else { 14.0 };

    let body_xml = find_tag_blocks(&doc_xml, "body")
        .into_iter()
        .next()
        .map_or(doc_xml.as_str(), |b| split_block(b).1);

    let max_runs = options.max_runs.unwrap_or(MAX_RUN_FALLBACK);
    let mut run_count = 0usize;
    let mut blocks = Vec::new();
    let mut media_paths = Vec::new();
    let mut warnings = Vec::new();
    let mut pending_bookmarks: Vec<String> = Vec::new();
    let mut first_page_setup: Option<DocxPageSetup> = None;
    let mut last_page_setup: Option<DocxPageSetup> = None;

    let body_xml = expand_alt_chunks_xml(
        body_xml,
        &doc_rels,
        bytes,
        &entries,
        &mut budget,
        &mut warnings,
    )?;
    let body_xml = strip_alternate_content(&body_xml);
    let body_xml = open_table_boxes(&body_xml, &styles);
    for (kind, blk) in direct_body_blocks(&body_xml) {
        if kind == "bookmarkStart" {
            pending_bookmarks.extend(attr_value(split_block(blk).0, "w:name"));
            continue;
        }
        if kind == "p" {
            let mut env = DocxParaEnv {
                styles: &styles,
                table_style: None,
                numbering: &mut numbering,
                rels: &doc_rels,
                num_rels: num_rels.as_ref(),
                existing_media: Some(&existing_media),
                auto_space_pt,
                run_count: &mut run_count,
                max_runs,
                warnings: &mut warnings,
            };
            blocks.extend(parse_paragraph_blocks(
                blk,
                &mut env,
                &mut pending_bookmarks,
            ));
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
                    settings_xml.as_deref(),
                );
                encode::apply_sect_pr(
                    sect_pr,
                    ps,
                    true,
                    &mut first_page_setup,
                    &mut last_page_setup,
                    &mut blocks,
                );
            }
        } else if kind == "tbl" {
            let mut t_env = TableParseEnv {
                styles: &styles,
                numbering: &mut numbering,
                rels: &doc_rels,
                num_rels: num_rels.as_ref(),
                existing_media: Some(&existing_media),
                auto_space_pt,
                run_count: &mut run_count,
                max_runs,
                warnings: &mut warnings,
                media_paths: &mut media_paths,
            };
            blocks.push(DocxBlock::Table(Box::new(parse_table_xml_full(
                blk, &mut t_env, 0,
            )?)));
        } else if kind == "sectPr" {
            let ps = parse_sect_pr_full(
                blk,
                bytes,
                &entries,
                &doc_rels,
                &styles,
                &mut budget,
                last_page_setup.as_ref(),
                settings_xml.as_deref(),
            );
            encode::apply_sect_pr(
                blk,
                ps,
                false,
                &mut first_page_setup,
                &mut last_page_setup,
                &mut blocks,
            );
        }
    }

    let mut page_setup = first_page_setup.unwrap_or_default();
    apply_even_and_odd(settings_xml.as_deref(), &mut page_setup, &mut blocks);
    let header_text = page_setup.headers.default_text.clone();
    let footer_text = page_setup.footers.default_text.clone();
    let headers = page_setup.headers.clone();
    let footers = page_setup.footers.clone();

    let fn_rels = read_text_opt(
        bytes,
        &entries,
        "word/_rels/footnotes.xml.rels",
        &mut budget,
    )
    .map_or_default(|r| parse_sheet_rels(&r, "word"));
    let en_rels = read_text_opt(bytes, &entries, "word/_rels/endnotes.xml.rels", &mut budget)
        .map_or_default(|r| parse_sheet_rels(&r, "word"));
    let targets = |rels: &HashMap<String, SheetRel>| {
        (!rels.is_empty()).then(|| {
            rels.iter()
                .map(|(id, rel)| (id.clone(), rel.target.clone()))
                .collect()
        })
    };
    page_setup.footnote_links = targets(&fn_rels);
    page_setup.endnote_links = targets(&en_rels);
    let mut footnotes = read_text_opt(bytes, &entries, "word/footnotes.xml", &mut budget)
        .map(|xml| parse_notes_xml_with_rels(&xml, "footnote", &styles, &fn_rels))
        .filter(|v| !v.is_empty());
    let mut endnotes = read_text_opt(bytes, &entries, "word/endnotes.xml", &mut budget)
        .map(|xml| parse_notes_xml_with_rels(&xml, "endnote", &styles, &en_rels))
        .filter(|v| !v.is_empty());
    let comments = read_text_opt(bytes, &entries, "word/comments.xml", &mut budget)
        .map_or_else(Vec::new, |xml| parse_comments_xml(&xml));
    let page_background = parse_page_background(&doc_xml, settings_xml.as_deref());
    let mut blocks = finalize_docx_blocks(blocks, page_background.as_deref());
    read_charts(&mut blocks, &mut |path| {
        read_text_opt(bytes, &entries, path, &mut budget)
    });
    resolve_note_labels(
        &mut blocks,
        footnotes.as_mut(),
        endnotes.as_mut(),
        &page_setup,
    );

    let media = encode::collect_media_and_warnings(
        bytes,
        &entries,
        &media_paths,
        &blocks,
        numbering,
        &mut budget,
        &mut warnings,
        options.defer_media,
    )?;

    let title = file_name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(file_name)
        .to_string();
    Ok(DocxDocumentModel {
        title,
        add_paragraph_spacing: legacy_auto_space,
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
