//! Full Rust PPTX presentation parser: ZIP -> slides, master/layout cache, theme, shapes (#3883).

pub mod ancestors;
pub mod embedded_media;
pub mod media;
pub mod shapes;
pub mod shapes_geom;
pub mod table_types;
pub mod tables;
pub mod text;
pub mod theme;
pub mod types;

use std::collections::{BTreeMap, HashMap};

use serde::Serialize;

use crate::pptx::ancestors::{
    CachedLayout, CachedMaster, find_entry, load_layout, part_rels_path, pick_slide_title,
    read_text_opt, show_master_sp,
};
use crate::pptx::embedded_media::parse_embedded_media;
use crate::pptx::media::{parse_comment_authors, parse_slide_comments};
use crate::pptx::shapes::{GroupTransform, MasterTxStyles, SlideWalkOut, walk_shape_tree};
use crate::pptx::tables::{PptxTablePalette, parse_table_styles_xml};
use crate::pptx::theme::{PptxThemeColors, parse_slide_background, split_block};
use crate::pptx::types::{PptxParseError, PptxParseOptions, PptxPresentationModel, PptxSlide};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::parse_sheet_rels;
use crate::xlsx::media::collect_unrenderable_media_warnings;
use crate::xlsx::zip::{
    ZIP_MAX_TOTAL_BYTES, ZipReadBudget, list_zip_entries, read_zip_entry_bytes,
};
use crate::xml_stream::find_attr;

pub const PPTX_MAX_SLIDES: usize = 512;
pub const PPTX_MAX_SHAPES: usize = 20_000;
const EMU_PER_PT: f64 = 12_700.0;
const MAGIC_VPW1: [u8; 4] = *b"VPW1";

fn derive_title(file_name: &str) -> String {
    let base = file_name.rsplit(['/', '\\']).next().unwrap_or(file_name);
    let stripped = base
        .strip_suffix(".pptx")
        .or_else(|| base.strip_suffix(".PPTX"))
        .unwrap_or(base);
    if stripped.is_empty() {
        "Presentation".to_string()
    } else {
        stripped.to_string()
    }
}

fn parse_slide_size(pres_xml: &str) -> (f64, f64) {
    let Some(blk) = find_tag_blocks(pres_xml, "sldSz").into_iter().next() else {
        return (720.0, 405.0);
    };
    let attrs = split_block(blk).0;
    let w = find_attr(attrs, "cx")
        .and_then(|s| s.parse::<f64>().ok())
        .map_or(720.0, |v| v / EMU_PER_PT);
    let h = find_attr(attrs, "cy")
        .and_then(|s| s.parse::<f64>().ok())
        .map_or(405.0, |v| v / EMU_PER_PT);
    (w, h)
}

fn is_slide_hidden(xml: &str) -> bool {
    let Some(sld) = find_tag_blocks(xml, "sld").into_iter().next() else {
        return false;
    };
    let show = find_attr(split_block(sld).0, "show");
    show.is_some_and(|v| v == "0" || v.eq_ignore_ascii_case("false"))
}

/// Parses raw `.pptx` bytes into `PptxPresentationModel` (#3883).
#[allow(clippy::too_many_lines)]
pub fn parse_pptx_archive(
    bytes: &[u8],
    file_name: &str,
    options: &PptxParseOptions,
) -> Result<PptxPresentationModel, PptxParseError> {
    let entries =
        list_zip_entries(bytes).map_err(|e| PptxParseError::document_open_failed(e.message))?;
    let mut budget = ZipReadBudget::new(ZIP_MAX_TOTAL_BYTES);
    let pres_xml =
        read_text_opt(bytes, &entries, "ppt/presentation.xml", &mut budget).ok_or_else(|| {
            PptxParseError::document_open_failed("Missing ppt/presentation.xml in PPTX archive.")
        })?;
    let (slide_width_pt, slide_height_pt) = parse_slide_size(&pres_xml);
    let pres_rels = read_text_opt(
        bytes,
        &entries,
        "ppt/_rels/presentation.xml.rels",
        &mut budget,
    )
    .map_or_default(|r| parse_sheet_rels(&r, "ppt"));

    let slide_paths: Vec<String> = find_tag_blocks(&pres_xml, "sldId")
        .into_iter()
        .filter_map(|blk| {
            let rid = find_attr(split_block(blk).0, "r:id")?;
            pres_rels
                .get(rid)
                .filter(|r| !r.is_external)
                .map(|r| r.target.clone())
        })
        .collect();
    if slide_paths.len() > PPTX_MAX_SLIDES {
        return Err(PptxParseError::document_open_failed(format!(
            "PPTX slide count ({}) exceeds safety limit ({PPTX_MAX_SLIDES}).",
            slide_paths.len()
        )));
    }

    let table_styles_xml = read_text_opt(bytes, &entries, "ppt/tableStyles.xml", &mut budget);
    let comment_authors = parse_comment_authors(bytes, &entries, &pres_rels, &mut budget);
    let mut table_styles_cache: HashMap<String, HashMap<String, PptxTablePalette>> = HashMap::new();
    let max_shapes = options.max_shapes.unwrap_or(PPTX_MAX_SHAPES);
    let mut shape_count = 0usize;
    let mut masters: HashMap<String, CachedMaster> = HashMap::new();
    let mut layouts: HashMap<String, CachedLayout> = HashMap::new();
    let mut slides = Vec::new();
    let mut visible_slide_paths: Vec<String> = Vec::new();
    let mut referenced_media: Vec<String> = Vec::new();
    let mut hidden_count = 0usize;

    for (raw_idx, slide_path) in slide_paths.iter().enumerate() {
        let Some(slide_xml) = read_text_opt(bytes, &entries, slide_path, &mut budget) else {
            continue;
        };
        if is_slide_hidden(&slide_xml) {
            hidden_count += 1;
            continue;
        }
        let (dir, rels_path) = part_rels_path(slide_path);
        let slide_rels_xml = read_text_opt(bytes, &entries, &rels_path, &mut budget);
        let slide_rels = slide_rels_xml
            .as_deref()
            .map_or_default(|r| parse_sheet_rels(r, &dir));
        let layout_path = slide_rels
            .values()
            .find(|r| !r.is_external && r.rel_type.ends_with("/slideLayout"))
            .map(|r| r.target.clone());
        if let Some(lp) = layout_path.as_deref()
            && !layouts.contains_key(lp)
        {
            let l = load_layout(
                bytes,
                &entries,
                lp,
                &mut budget,
                &mut masters,
                &mut shape_count,
                max_shapes,
            )?;
            layouts.insert(lp.to_string(), l);
        }
        let layout = layout_path.as_deref().and_then(|lp| layouts.get(lp));
        let master = layout
            .and_then(|l| l.master_path.as_deref())
            .and_then(|mp| masters.get(mp));
        let theme = master.map_or_else(PptxThemeColors::with_defaults, |m| m.theme.clone());
        let tx_styles = master.map_or_else(MasterTxStyles::default, |m| m.tx_styles.clone());
        let empty_ph = HashMap::new();
        let placeholders = layout.map_or(&empty_ph, |l| &l.placeholders);

        let show_master = show_master_sp(&slide_xml, "sld") && layout.is_none_or(|l| l.show_master);
        let mut text_boxes = Vec::new();
        let mut connectors = Vec::new();
        let mut elements = Vec::new();
        if show_master && let Some(m) = master {
            text_boxes.extend(m.boxes.clone());
            connectors.extend(m.connectors.clone());
            elements.extend(m.elements.clone());
        }
        if let Some(l) = layout {
            text_boxes.extend(l.boxes.clone());
            connectors.extend(l.connectors.clone());
            elements.extend(l.elements.clone());
        }
        let mut own_boxes = Vec::new();
        let mut images = Vec::new();
        let mut tables = Vec::new();
        let mut charts = Vec::new();
        let empty_ts = HashMap::new();
        let ts_key = layout
            .and_then(|l| l.master_path.as_deref())
            .unwrap_or("")
            .to_string();
        let table_styles = if let Some(xml) = table_styles_xml.as_deref() {
            table_styles_cache
                .entry(ts_key)
                .or_insert_with(|| parse_table_styles_xml(xml, &theme))
        } else {
            &empty_ts
        };
        if let Some(tree) = find_tag_blocks(&slide_xml, "spTree").into_iter().next() {
            let mut out = SlideWalkOut {
                boxes: &mut own_boxes,
                connectors: &mut connectors,
                images: &mut images,
                tables: &mut tables,
                charts: &mut charts,
                elements: &mut elements,
                zip_bytes: bytes,
                zip_entries: &entries,
                budget: &mut budget,
            };
            walk_shape_tree(
                split_block(tree).1,
                GroupTransform::default(),
                &theme,
                placeholders,
                &tx_styles,
                &slide_rels,
                table_styles,
                false,
                &mut shape_count,
                max_shapes,
                &mut out,
            )?;
        }
        for img in &images {
            referenced_media.push(img.media_path.to_ascii_lowercase());
        }
        let comments = parse_slide_comments(
            bytes,
            &entries,
            &slide_rels,
            &comment_authors,
            slides.len(),
            slide_width_pt,
            slide_height_pt,
            &mut budget,
        );
        let title = pick_slide_title(&own_boxes, &text_boxes, raw_idx + 1);
        text_boxes.extend(own_boxes);

        let (s_bg, s_grad) = parse_slide_background(&slide_xml, &theme);
        let background_color = s_bg
            .or_else(|| layout.and_then(|l| l.bg_color.clone()))
            .or_else(|| master.and_then(|m| m.bg_color.clone()))
            .or_else(|| Some("#ffffff".to_string()));
        let background_gradient = s_grad
            .or_else(|| layout.and_then(|l| l.bg_grad.clone()))
            .or_else(|| master.and_then(|m| m.bg_grad.clone()));

        let embedded_media = slide_rels_xml.as_deref().map_or_else(Vec::new, |rx| {
            parse_embedded_media(&slide_xml, rx, &slide_rels, &entries, &images)
        });
        visible_slide_paths.push(slide_path.clone());
        slides.push(PptxSlide {
            slide_index: slides.len(),
            title,
            background_color,
            background_gradient,
            text_boxes,
            images,
            tables,
            connectors: (!connectors.is_empty()).then_some(connectors),
            elements: (!elements.is_empty()).then_some(elements),
            charts: (!charts.is_empty()).then_some(charts),
            comments: (!comments.is_empty()).then_some(comments),
            embedded_media: (!embedded_media.is_empty()).then_some(embedded_media),
        });
    }

    let path_to_index: HashMap<String, usize> = visible_slide_paths
        .into_iter()
        .enumerate()
        .map(|(i, p)| (p.to_ascii_lowercase(), i))
        .collect();
    for slide in &mut slides {
        for tb in &mut slide.text_boxes {
            for p in &mut tb.paragraphs {
                if let Some(runs) = &mut p.runs {
                    for run in runs {
                        if let Some(dest) = run.dest_slide_path.as_deref()
                            && let Some(&idx) = path_to_index.get(&dest.to_ascii_lowercase())
                        {
                            run.dest_slide_index = Some(idx);
                        }
                    }
                }
            }
        }
    }

    let mut media = BTreeMap::new();
    for lower_path in &referenced_media {
        if let Some(entry) = find_entry(&entries, lower_path)
            && !media.contains_key(&entry.name)
            && let Ok(data) = read_zip_entry_bytes(bytes, entry, &mut budget)
        {
            media.insert(entry.name.clone(), data);
        }
    }

    let mut warnings = Vec::new();
    if hidden_count > 0 {
        warnings.push(format!("Skipped {hidden_count} hidden slide(s)."));
    }
    collect_unrenderable_media_warnings(&referenced_media, &media, &mut warnings);

    Ok(PptxPresentationModel {
        title: derive_title(file_name),
        slide_width_pt,
        slide_height_pt,
        slides,
        media,
        parser_path: "wasm",
        warnings: (!warnings.is_empty()).then_some(warnings),
    })
}

#[derive(Serialize)]
struct PptxOkEnvelope<'a> {
    ok: bool,
    presentation: &'a PptxPresentationModel,
}

#[derive(Serialize)]
struct PptxErrEnvelope<'a> {
    ok: bool,
    code: &'static str,
    message: &'a str,
}

#[must_use]
pub fn parse_pptx_archive_json(
    bytes: &[u8],
    file_name: &str,
    options: &PptxParseOptions,
) -> String {
    match parse_pptx_archive(bytes, file_name, options) {
        Ok(pres) => serde_json::to_string(&PptxOkEnvelope {
            ok: true,
            presentation: &pres,
        })
        .unwrap_or_default(),
        Err(err) => serde_json::to_string(&PptxErrEnvelope {
            ok: false,
            code: err.code,
            message: &err.message,
        })
        .unwrap_or_default(),
    }
}

/// Encodes a PPTX archive into a compact `VPW1` binary frame:
/// `b"VPW1" + u32 meta_len + json + u32 media_count + [u32 path_len, path, u32 data_len, data]...`
#[must_use]
pub fn parse_pptx_archive_binary(
    bytes: &[u8],
    file_name: &str,
    options: &PptxParseOptions,
) -> Vec<u8> {
    let (json, media) = match parse_pptx_archive(bytes, file_name, options) {
        Ok(pres) => {
            let json = serde_json::to_string(&PptxOkEnvelope {
                ok: true,
                presentation: &pres,
            })
            .unwrap_or_default();
            (json, pres.media)
        }
        Err(err) => {
            let json = serde_json::to_string(&PptxErrEnvelope {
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
    out.extend_from_slice(&MAGIC_VPW1);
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
