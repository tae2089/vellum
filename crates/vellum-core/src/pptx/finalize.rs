//! PPTX finalization (slide jump targets, media extraction, warnings) and VPW1/JSON encoding.

use std::collections::{BTreeMap, HashMap};

use serde::Serialize;

use crate::pptx::ancestors::find_entry;
use crate::pptx::archive_meta::is_av_media_ext;
use crate::pptx::effects::UNSUPPORTED_EFFECTS_WARNING;
use crate::pptx::embedded_media::UNSUPPORTED_MEDIA_WARNING;
use crate::pptx::media::PptxImage;
use crate::pptx::tables::collect_table_media;
use crate::pptx::types::PptxShapeLink;
use crate::pptx::types::{
    PptxParagraph, PptxParseOptions, PptxPresentationModel, PptxSlide, PptxSlideElement,
};
use crate::xlsx::media::collect_unrenderable_media_warnings;
use crate::xlsx::zip::{ZIP_MAX_ENTRY_BYTES, ZipEntryMeta, ZipReadBudget, read_zip_entry_bytes};

const MAGIC_VPW1: [u8; 4] = *b"VPW1";
const UNAVAILABLE_IMAGE: &str = "pptx-image-unavailable:/";

fn collect_picture_media(picture: &PptxImage, paths: &mut Vec<String>) {
    let path = &picture.media_path;
    paths.push(if path.starts_with(UNAVAILABLE_IMAGE) {
        path.clone()
    } else {
        path.to_ascii_lowercase()
    });
    if let Some(brush) = &picture.fill_image {
        paths.push(brush.path.to_ascii_lowercase());
    }
}

pub(crate) fn collect_slide_media(slide: &PptxSlide, paths: &mut Vec<String>) {
    for picture in &slide.images {
        collect_picture_media(picture, paths);
    }
    paths.extend(
        slide
            .text_boxes
            .iter()
            .filter_map(|shape| shape.fill_image_path.as_ref())
            .map(|path| path.to_ascii_lowercase()),
    );
    for element in slide.elements.iter().flatten() {
        match element {
            PptxSlideElement::TextBox(shape) => {
                if let Some(path) = &shape.fill_image_path {
                    paths.push(path.to_ascii_lowercase());
                }
            }
            PptxSlideElement::Image(picture) => collect_picture_media(picture, paths),
            _ => (),
        }
    }
    collect_table_media(&slide.tables, paths);
    if let Some(path) = &slide.background_image_path {
        paths.push(path.to_ascii_lowercase());
    }
}

pub(crate) fn resolve_slide_jumps(slides: &mut [PptxSlide], visible_slide_paths: Vec<String>) {
    let path_to_index: HashMap<String, usize> = visible_slide_paths
        .into_iter()
        .enumerate()
        .map(|(i, p)| (p.to_ascii_lowercase(), i))
        .collect();
    let count = slides.len();
    for (at, slide) in slides.iter_mut().enumerate() {
        let resolve = |dest: &str| match dest {
            "jump:firstslide" => Some(0),
            "jump:lastslide" => count.checked_sub(1),
            "jump:nextslide" => at.checked_add(1).filter(|i| *i < count),
            "jump:previousslide" => at.checked_sub(1),
            _ => path_to_index.get(&dest.to_ascii_lowercase()).copied(),
        };
        for text in &mut slide.text_boxes {
            resolve_paragraph_jumps(&mut text.paragraphs, &resolve);
            resolve_link(&mut text.link, &resolve);
        }
        for image in &mut slide.images {
            resolve_link(&mut image.link, &resolve);
        }
        for table in &mut slide.tables {
            for cell in table.cells.iter_mut().flatten() {
                resolve_paragraph_jumps(&mut cell.paragraphs, &resolve);
            }
        }
    }
}

fn resolve_link(link: &mut PptxShapeLink, resolve: &impl Fn(&str) -> Option<usize>) {
    if let Some(path) = link.dest_slide_path.as_deref() {
        link.dest_slide_index = resolve(path);
    }
}

fn resolve_paragraph_jumps(
    paragraphs: &mut [PptxParagraph],
    resolve: &impl Fn(&str) -> Option<usize>,
) {
    for paragraph in paragraphs {
        for run in paragraph.runs.iter_mut().flatten() {
            if let Some(path) = run.dest_slide_path.as_deref() {
                run.dest_slide_index = resolve(path);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn collect_media_and_warnings(
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    referenced_media: &[String],
    budget: &mut ZipReadBudget,
    hidden_count: usize,
    dup_refs: usize,
    has_any_unsupported_media: bool,
    has_any_unsupported_effects: bool,
    defer_media: bool,
) -> (BTreeMap<String, Vec<u8>>, Vec<String>) {
    let mut media = BTreeMap::new();
    let mut warnings = Vec::new();
    if !defer_media {
        for lower_path in referenced_media {
            if let Some(entry) = find_entry(entries, lower_path)
                && !media.contains_key(&entry.name)
                && let Ok(data) = read_zip_entry_bytes(bytes, entry, budget)
            {
                media.insert(entry.name.clone(), data);
            }
        }
        for entry in entries {
            if entry.name.to_ascii_lowercase().starts_with("ppt/media/")
                && is_av_media_ext(&entry.name)
                && entry.uncompressed_size > ZIP_MAX_ENTRY_BYTES
            {
                warnings.push(format!("Skipped oversized media file ({}).", entry.name));
            }
        }
        collect_unrenderable_media_warnings(referenced_media, &media, &mut warnings);
    }
    for warning in &mut warnings {
        if let Some(label) = warning
            .strip_prefix("Missing embedded image: ")
            .and_then(|path| path.strip_prefix(UNAVAILABLE_IMAGE))
        {
            *warning = format!("Missing embedded image: {label}");
        }
    }
    if hidden_count > 0 {
        warnings.push(format!("Skipped {hidden_count} hidden slide(s)."));
    }
    if dup_refs > 0 {
        warnings.push(format!("Skipped {dup_refs} duplicate slide reference(s)."));
    }
    if has_any_unsupported_effects {
        warnings.push(UNSUPPORTED_EFFECTS_WARNING.to_string());
    }
    if has_any_unsupported_media {
        warnings.push(UNSUPPORTED_MEDIA_WARNING.to_string());
    }
    (media, warnings)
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
    match crate::pptx::parse_pptx_archive(bytes, file_name, options) {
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

#[must_use]
pub fn parse_pptx_archive_binary(
    bytes: &[u8],
    file_name: &str,
    options: &PptxParseOptions,
) -> Vec<u8> {
    let (json, media) = match crate::pptx::parse_pptx_archive(bytes, file_name, options) {
        Ok(pres) => (
            serde_json::to_string(&PptxOkEnvelope {
                ok: true,
                presentation: &pres,
            })
            .unwrap_or_default(),
            pres.media,
        ),
        Err(err) => (
            serde_json::to_string(&PptxErrEnvelope {
                ok: false,
                code: err.code,
                message: &err.message,
            })
            .unwrap_or_default(),
            BTreeMap::new(),
        ),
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
