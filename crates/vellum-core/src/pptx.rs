//! Full Rust PPTX presentation parser: ZIP -> slides, master/layout cache, theme, shapes (#3883).

pub mod ancestors;
pub mod archive_meta;
pub mod bullets;
pub mod chart_extras;
pub mod embedded_media;
pub mod finalize;
pub mod media;
pub mod shape_styles;
pub mod shapes;
pub mod shapes_geom;
pub mod slide_types;
pub mod symbol_bullets;
pub mod table_types;
pub mod tables;
pub mod text;
pub mod text_props;
pub mod text_types;
pub mod theme;
pub mod theme_extra;
pub mod types;

use std::collections::HashMap;

use crate::pptx::ancestors::{
    CachedLayout, CachedMaster, find_rel_target, load_layout, part_rels_path, pick_slide_title,
    read_text_checked, read_text_opt, show_master_sp,
};
use crate::pptx::archive_meta::{
    assert_pptx_archive_budget, collect_slide_paths, derive_title, is_slide_hidden,
    parse_first_slide_num, parse_slide_size,
};
use crate::pptx::embedded_media::{parse_embedded_media, slide_has_media_declaration};
use crate::pptx::finalize::{collect_media_and_warnings, resolve_slide_jumps};
pub use crate::pptx::finalize::{parse_pptx_archive_binary, parse_pptx_archive_json};
use crate::pptx::media::{parse_comment_authors, parse_slide_comments};
use crate::pptx::shapes::{GroupTransform, MasterTxStyles, SlideWalkOut, walk_shape_tree};
use crate::pptx::tables::{PptxTablePalette, parse_table_styles_xml};
use crate::pptx::theme::{PptxThemeColors, split_block};
use crate::pptx::theme_extra::{parse_slide_background_rich, with_clr_map_override};
use crate::pptx::types::{PptxParseError, PptxParseOptions, PptxPresentationModel, PptxSlide};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::parse_sheet_rels;
use crate::xlsx::zip::{ZIP_MAX_TOTAL_BYTES, ZipReadBudget, list_zip_entries};

pub const PPTX_MAX_SLIDES: usize = 512;
pub const PPTX_MAX_SHAPES: usize = 20_000;

#[allow(clippy::too_many_lines)]
pub fn parse_pptx_archive(
    bytes: &[u8],
    file_name: &str,
    options: &PptxParseOptions,
) -> Result<PptxPresentationModel, PptxParseError> {
    let entries =
        list_zip_entries(bytes).map_err(|e| PptxParseError::document_open_failed(e.message))?;
    assert_pptx_archive_budget(&entries)?;
    let mut budget = ZipReadBudget::new(ZIP_MAX_TOTAL_BYTES);
    let pres_xml = read_text_checked(bytes, &entries, "ppt/presentation.xml", &mut budget)?
        .ok_or_else(|| {
            PptxParseError::document_open_failed("Missing ppt/presentation.xml in PPTX archive.")
        })?;
    let (slide_width_pt, slide_height_pt) = parse_slide_size(&pres_xml);
    let first_slide_num = parse_first_slide_num(&pres_xml);
    let default_text_style_xml = find_tag_blocks(&pres_xml, "defaultTextStyle")
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).1);
    let pres_rels = read_text_checked(
        bytes,
        &entries,
        "ppt/_rels/presentation.xml.rels",
        &mut budget,
    )?
    .map_or_default(|r| parse_sheet_rels(&r, "ppt"));
    let (slide_paths, dup_refs) = collect_slide_paths(&pres_xml, &pres_rels, &entries);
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
    let mut has_any_unsupported_media = false;

    for (raw_idx, slide_path) in slide_paths.iter().enumerate() {
        let Some(slide_xml) = read_text_checked(bytes, &entries, slide_path, &mut budget)? else {
            continue;
        };
        if is_slide_hidden(&slide_xml) {
            hidden_count += 1;
            continue;
        }
        let slide_number = first_slide_num + raw_idx;
        let (dir, rels_path) = part_rels_path(slide_path);
        let slide_rels_xml = read_text_checked(bytes, &entries, &rels_path, &mut budget)?;
        let slide_rels = slide_rels_xml
            .as_deref()
            .map_or_default(|r| parse_sheet_rels(r, &dir));
        let layout_path = find_rel_target(&slide_rels, "/slideLayout", "slidelayouts/");
        let layout_is_new = layout_path
            .as_deref()
            .is_some_and(|lp| !layouts.contains_key(lp));
        if let Some(lp) = layout_path.as_deref()
            && layout_is_new
        {
            let l = load_layout(
                bytes,
                &entries,
                lp,
                default_text_style_xml,
                &mut budget,
                &mut masters,
                &mut shape_count,
                max_shapes,
                &mut referenced_media,
            )?;
            layouts.insert(lp.to_string(), l);
        }
        let layout = layout_path.as_deref().and_then(|lp| layouts.get(lp));
        let master = layout
            .and_then(|l| l.master_path.as_deref())
            .and_then(|mp| masters.get(mp));
        let master_theme = master
            .map(|m| &m.theme)
            .cloned()
            .unwrap_or_else(PptxThemeColors::with_defaults);
        let parent_theme = layout
            .and_then(|l| l.theme_override.as_ref())
            .cloned()
            .unwrap_or_else(|| master_theme.clone());
        let theme = with_clr_map_override(&master_theme, &parent_theme, &slide_xml);
        let tx_styles = master.map_or_else(MasterTxStyles::default, |m| m.tx_styles.clone());
        let empty_ph = HashMap::new();
        let placeholders = layout.map_or_else(
            || master.map_or(&empty_ph, |m| &m.placeholders),
            |l| &l.placeholders,
        );
        let empty_anc = HashMap::new();
        let ph_anchors = layout.map_or_else(
            || master.map_or(&empty_anc, |m| &m.placeholder_anchors),
            |l| &l.placeholder_anchors,
        );

        let show_master = show_master_sp(&slide_xml, "sld") && layout.is_none_or(|l| l.show_master);
        let mut text_boxes = Vec::new();
        let mut connectors = Vec::new();
        let mut elements = Vec::new();
        let mut images = Vec::new();
        let mut tables = Vec::new();
        let mut charts = Vec::new();
        if !layout_is_new {
            if show_master && let Some(m) = master {
                shape_count += m.shape_count;
            }
            if let Some(l) = layout {
                shape_count += l.shape_count;
            }
            if shape_count > max_shapes {
                return Err(PptxParseError::document_open_failed(format!(
                    "PPTX shape count ({shape_count}) exceeds safety limit ({max_shapes})."
                )));
            }
        }
        if show_master && let Some(m) = master {
            if m.has_slidenum_fld
                && let Some(tree) = find_tag_blocks(&m.xml, "spTree").into_iter().next()
            {
                let mut tmp = 0usize;
                let mut out = SlideWalkOut {
                    boxes: &mut text_boxes,
                    connectors: &mut connectors,
                    images: &mut images,
                    tables: &mut tables,
                    charts: &mut charts,
                    elements: &mut elements,
                    zip_bytes: bytes,
                    zip_entries: &entries,
                    budget: &mut budget,
                    extra_media: &mut referenced_media,
                };
                walk_shape_tree(
                    split_block(tree).1,
                    GroupTransform::default(),
                    &m.theme,
                    &m.placeholders,
                    &tx_styles,
                    &m.rels,
                    &HashMap::new(),
                    true,
                    slide_number,
                    &mut tmp,
                    usize::MAX,
                    &mut out,
                )?;
            } else {
                text_boxes.extend(m.boxes.clone());
                connectors.extend(m.connectors.clone());
                elements.extend(m.elements.clone());
            }
        }
        if let Some(l) = layout {
            if l.has_slidenum_fld
                && let Some(tree) = find_tag_blocks(&l.xml, "spTree").into_iter().next()
            {
                let mut tmp = 0usize;
                let mut out = SlideWalkOut {
                    boxes: &mut text_boxes,
                    connectors: &mut connectors,
                    images: &mut images,
                    tables: &mut tables,
                    charts: &mut charts,
                    elements: &mut elements,
                    zip_bytes: bytes,
                    zip_entries: &entries,
                    budget: &mut budget,
                    extra_media: &mut referenced_media,
                };
                walk_shape_tree(
                    split_block(tree).1,
                    GroupTransform::default(),
                    &parent_theme,
                    placeholders,
                    &tx_styles,
                    &l.rels,
                    &HashMap::new(),
                    true,
                    slide_number,
                    &mut tmp,
                    usize::MAX,
                    &mut out,
                )?;
            } else {
                text_boxes.extend(l.boxes.clone());
                connectors.extend(l.connectors.clone());
                elements.extend(l.elements.clone());
            }
        }
        let mut own_boxes = Vec::new();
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
                extra_media: &mut referenced_media,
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
                slide_number,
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
        for tb in &mut own_boxes {
            if tb.anchor.is_none() && tb.is_title == Some(true) {
                tb.anchor = ph_anchors
                    .get("title")
                    .or_else(|| ph_anchors.get("ctrtitle"))
                    .cloned();
            }
        }
        let title = pick_slide_title(&own_boxes, &text_boxes, raw_idx + 1);
        text_boxes.extend(own_boxes);

        let (s_bg, s_grad, s_bg_img) = parse_slide_background_rich(&slide_xml, &theme, &slide_rels);
        if let Some(ref p) = s_bg_img {
            referenced_media.push(p.to_ascii_lowercase());
        }
        let background_color = s_bg
            .or_else(|| {
                // Re-resolve master/layout bgRef if slide overrides clrMap (#2481).
                if !find_tag_blocks(&slide_xml, "clrMapOvr").is_empty() {
                    if let Some(l) = layout
                        && let (Some(c), _, _) =
                            parse_slide_background_rich(&l.xml, &theme, &l.rels)
                    {
                        return Some(c);
                    }
                    if let Some(m) = master
                        && let (Some(c), _, _) =
                            parse_slide_background_rich(&m.xml, &theme, &m.rels)
                    {
                        return Some(c);
                    }
                }
                layout
                    .and_then(|l| l.bg_color.clone())
                    .or_else(|| master.and_then(|m| m.bg_color.clone()))
            })
            .or_else(|| Some("#ffffff".to_string()));
        let background_gradient = s_grad
            .or_else(|| layout.and_then(|l| l.bg_grad.clone()))
            .or_else(|| master.and_then(|m| m.bg_grad.clone()));
        let background_image_path = s_bg_img
            .or_else(|| layout.and_then(|l| l.bg_image.clone()))
            .or_else(|| master.and_then(|m| m.bg_image.clone()));

        let embedded_media = slide_rels_xml.as_deref().map_or_else(Vec::new, |rx| {
            parse_embedded_media(&slide_xml, rx, &slide_rels, &entries, &images)
        });
        let has_unsupported_media =
            slide_has_media_declaration(&slide_xml) && embedded_media.is_empty();
        if has_unsupported_media {
            has_any_unsupported_media = true;
        }
        visible_slide_paths.push(slide_path.clone());
        slides.push(PptxSlide {
            slide_index: slides.len(),
            title,
            background_color,
            background_gradient,
            background_image_path,
            text_boxes,
            images,
            tables,
            connectors: (!connectors.is_empty()).then_some(connectors),
            elements: (!elements.is_empty()).then_some(elements),
            charts: (!charts.is_empty()).then_some(charts),
            comments: (!comments.is_empty()).then_some(comments),
            embedded_media: (!embedded_media.is_empty()).then_some(embedded_media),
            has_unsupported_media: has_unsupported_media.then_some(true),
        });
    }

    resolve_slide_jumps(&mut slides, visible_slide_paths);
    let (media, warnings) = collect_media_and_warnings(
        bytes,
        &entries,
        &referenced_media,
        &mut budget,
        hidden_count,
        dup_refs,
        has_any_unsupported_media,
    );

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
