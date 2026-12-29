//! PPTX archive metadata, slide discovery, and ZIP budget guards.

use std::collections::{HashMap, HashSet};

use crate::pptx::ancestors::{
    CachedLayout, CachedMaster, part_rels_path, read_text_opt, theme_entry,
};
use crate::pptx::slide_types::PptxPictureTile;
use crate::pptx::theme::{PptxThemeColors, parse_theme_xml, split_block};
use crate::pptx::theme_extra::{
    parse_background_tile, parse_slide_background_rich, with_clr_map_override,
};
use crate::pptx::types::{PptxGradientFill, PptxParseError};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::{SheetRel, parse_sheet_rels};
use crate::xlsx::zip::{ZIP_MAX_TOTAL_BYTES, ZipEntryMeta, ZipReadBudget};
use crate::xml_stream::find_attr;

const EMU_PER_PT: f64 = 12_700.0;

/// Read a linked (or fallback) theme and the relationships of its format-matrix pictures.
pub(crate) fn read_presentation_theme(
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    linked: Option<&str>,
    budget: &mut ZipReadBudget,
) -> PptxThemeColors {
    let Some(entry) = theme_entry(entries, linked) else {
        return PptxThemeColors::with_defaults();
    };
    let Some(xml) = read_text_opt(bytes, entries, &entry.name, budget) else {
        return PptxThemeColors::with_defaults();
    };
    let mut theme = parse_theme_xml(&xml);
    if theme.format_scheme.contains("blip") {
        let (dir, rels_path) = part_rels_path(&entry.name);
        if let Some(rels) = read_text_opt(bytes, entries, &rels_path, budget) {
            theme.format_rels = parse_sheet_rels(&rels, &dir);
        }
    }
    theme
}

pub(crate) fn resolve_slide_theme(
    master: Option<&CachedMaster>,
    layout: Option<&CachedLayout>,
    slide_xml: &str,
    fallback: &mut Option<PptxThemeColors>,
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    budget: &mut ZipReadBudget,
) -> (PptxThemeColors, PptxThemeColors) {
    let base = master.map_or_else(
        || {
            fallback
                .get_or_insert_with(|| read_presentation_theme(bytes, entries, None, budget))
                .clone()
        },
        |m| m.theme.clone(),
    );
    let parent = match layout {
        Some(l) if master.is_none() && l.theme_override.is_some() => {
            with_clr_map_override(&base, &base, &l.xml)
        }
        Some(l) => l.theme_override.clone().unwrap_or_else(|| base.clone()),
        None => base.clone(),
    };
    (with_clr_map_override(&base, &parent, slide_xml), parent)
}

#[derive(Default)]
pub(crate) struct SlideBackground {
    pub color: Option<String>,
    pub gradient: Option<PptxGradientFill>,
    pub image_path: Option<String>,
    pub tile: Option<PptxPictureTile>,
}

pub(crate) fn resolve_slide_background(
    slide_xml: &str,
    theme: &PptxThemeColors,
    slide_rels: &HashMap<String, SheetRel>,
    layout: Option<&CachedLayout>,
    master: Option<&CachedMaster>,
) -> SlideBackground {
    let layout_source = layout.map(|p| {
        (
            p.xml.as_str(),
            &p.rels,
            Some((&p.bg_color, &p.bg_grad, &p.bg_image)),
        )
    });
    let master_source = master.map(|p| {
        (
            p.xml.as_str(),
            &p.rels,
            Some((&p.bg_color, &p.bg_grad, &p.bg_image)),
        )
    });
    let remap = !find_tag_blocks(slide_xml, "clrMapOvr").is_empty();
    let sources = [
        Some((slide_xml, slide_rels, None)),
        layout_source,
        master_source,
    ];
    for (xml, rels, cached) in sources.into_iter().flatten() {
        let (color, gradient, image_path) = match cached.filter(|_| !remap) {
            Some((c, g, i)) => (c.clone(), g.clone(), i.clone()),
            None => parse_slide_background_rich(xml, theme, rels),
        };
        if color.is_some() || gradient.is_some() || image_path.is_some() {
            let tile = image_path.as_ref().and_then(|_| parse_background_tile(xml));
            return SlideBackground {
                color,
                gradient,
                image_path,
                tile,
            };
        }
    }
    SlideBackground::default()
}

pub(crate) fn derive_title(file_name: &str) -> String {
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

pub(crate) fn is_av_media_ext(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    [
        ".mp4", ".mov", ".avi", ".wmv", ".mkv", ".webm", ".m4v", ".mp3", ".wav", ".m4a", ".ogg",
        ".flac",
    ]
    .iter()
    .any(|ext| lower.ends_with(ext))
}

pub(crate) fn assert_pptx_archive_budget(entries: &[ZipEntryMeta]) -> Result<(), PptxParseError> {
    let mut total = 0usize;
    for entry in entries {
        if is_av_media_ext(&entry.name) {
            continue;
        }
        total = total.saturating_add(entry.uncompressed_size);
        if total > ZIP_MAX_TOTAL_BYTES {
            return Err(PptxParseError::document_open_failed(format!(
                "ZIP archive exceeds maximum decompressed size limit ({ZIP_MAX_TOTAL_BYTES} bytes)."
            )));
        }
    }
    Ok(())
}

pub(crate) fn parse_slide_size(pres_xml: &str) -> (f64, f64) {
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

pub(crate) fn parse_first_slide_num(pres_xml: &str) -> usize {
    find_tag_blocks(pres_xml, "presentation")
        .into_iter()
        .next()
        .and_then(|blk| find_attr(split_block(blk).0, "firstSlideNum"))
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(1)
}

pub(crate) fn is_slide_hidden(xml: &str) -> bool {
    find_tag_blocks(xml, "sld")
        .into_iter()
        .next()
        .and_then(|sld| find_attr(split_block(sld).0, "show"))
        .is_some_and(|v| v == "0" || v.eq_ignore_ascii_case("false"))
}

pub(crate) fn collect_slide_paths(
    pres_xml: &str,
    pres_rels: &HashMap<String, SheetRel>,
    entries: &[ZipEntryMeta],
) -> (Vec<String>, usize) {
    let mut paths = Vec::new();
    let mut seen_rids = HashSet::new();
    let mut seen_targets = HashSet::new();
    let mut dup_count = 0usize;
    for blk in find_tag_blocks(pres_xml, "sldId") {
        let Some(rid) = find_attr(split_block(blk).0, "r:id") else {
            continue;
        };
        if !seen_rids.insert(rid.to_string()) {
            dup_count += 1;
            continue;
        }
        let Some(rel) = pres_rels.get(rid).filter(|r| !r.is_external) else {
            continue;
        };
        let norm = rel.target.to_ascii_lowercase();
        if !seen_targets.insert(norm) {
            dup_count += 1;
            continue;
        }
        paths.push(rel.target.clone());
    }
    if paths.is_empty() {
        let mut fallback: Vec<(usize, String)> = entries
            .iter()
            .filter_map(|e| {
                let lower = e.name.to_ascii_lowercase();
                let num_s = lower
                    .strip_prefix("ppt/slides/slide")?
                    .strip_suffix(".xml")?;
                let num = num_s.parse::<usize>().ok()?;
                Some((num, e.name.clone()))
            })
            .collect();
        fallback.sort_by_key(|(n, _)| *n);
        paths = fallback.into_iter().map(|(_, p)| p).collect();
    }
    (paths, dup_count)
}
