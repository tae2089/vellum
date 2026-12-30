//! PPTX embedded audio/video media extraction matching `pptx-shape/embedded-media.ts` (#3381).

use std::collections::{HashMap, HashSet};

use serde::Serialize;

use crate::pptx::ancestors::find_entry;
use crate::pptx::media::PptxImage;
use crate::pptx::shapes_geom::{is_pptx_node_hidden, read_box_from_xfrm};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xlsx::zip::{ZIP_MAX_ENTRY_BYTES, ZipEntryMeta};
use crate::xml_stream::find_attr;

const MAX_CLIPS_PER_SLIDE: usize = 64;

pub(crate) const UNSUPPORTED_MEDIA_WARNING: &str =
    "This presentation contains video or audio that cannot be played in the viewer.";

#[must_use]
fn slide_has_media_declaration(slide_xml: &str) -> bool {
    ["audioFile", "wavAudioFile", "videoFile", "audioCd", "media"]
        .iter()
        .any(|t| crate::xml_tag_scan::xml_has_local_tag(slide_xml, t))
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PptxMediaRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxEmbeddedMedia {
    pub id: String,
    pub kind: &'static str,
    pub mime_type: String,
    pub title: String,
    pub archive_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rect: Option<PptxMediaRect>,
}

fn is_local_part(path: &str) -> bool {
    !path.contains([':', '\\', '?', '#'])
        && path
            .split('/')
            .all(|p| !p.is_empty() && p != "." && p != "..")
}

fn resolve_clip_mime(path: &str, expected: Option<&str>) -> Option<&'static str> {
    let ext = path.rsplit('.').next()?.to_ascii_lowercase();
    let mime = match ext.as_str() {
        "wav" => "audio/wav",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "oga" | "ogg" => "audio/ogg",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "ogv" => "video/ogg",
        _ => return None,
    };
    if let Some(kind) = expected {
        if mime.starts_with(kind) {
            return Some(mime);
        }
        return match (ext.as_str(), kind) {
            ("mp4", "audio") => Some("audio/mp4"),
            ("webm", "audio") => Some("audio/webm"),
            ("ogg", "video") => Some("video/ogg"),
            _ => None,
        };
    }
    Some(mime)
}

fn internal_media_rels<'a>(
    rels_xml: &str,
    rels: &'a HashMap<String, SheetRel>,
) -> HashMap<String, &'a str> {
    let mut out = HashMap::new();
    for blk in find_tag_blocks(rels_xml, "Relationship") {
        let attrs = split_block(blk).0;
        let mode = find_attr(attrs, "TargetMode");
        if mode.is_some_and(|m| !m.eq_ignore_ascii_case("internal")) {
            continue;
        }
        let Some(rel_type) = find_attr(attrs, "Type") else {
            continue;
        };
        if !(rel_type.ends_with("/audio")
            || rel_type.ends_with("/video")
            || rel_type.ends_with("/media"))
        {
            continue;
        }
        let Some(id) = find_attr(attrs, "Id") else {
            continue;
        };
        if let Some(rel) = rels.get(id)
            && !rel.is_external
            && is_local_part(&rel.target)
        {
            out.insert(id.to_string(), rel.target.as_str());
        }
    }
    out
}

fn expected_kind(pic_body: &str) -> Option<&'static str> {
    if !find_tag_blocks(pic_body, "videoFile").is_empty() {
        Some("video")
    } else if !find_tag_blocks(pic_body, "audioFile").is_empty()
        || !find_tag_blocks(pic_body, "wavAudioFile").is_empty()
    {
        Some("audio")
    } else {
        None
    }
}

fn clip_rect(
    pic_body: &str,
    rels: &HashMap<String, SheetRel>,
    images: &[PptxImage],
) -> Option<PptxMediaRect> {
    let poster = find_tag_blocks(pic_body, "blip")
        .into_iter()
        .next()
        .and_then(|b| find_attr(split_block(b).0, "r:embed"))
        .and_then(|rid| rels.get(rid))
        .map(|r| r.target.as_str());
    if let Some(p) = poster {
        let mut matched = images.iter().filter(|img| img.media_path == p);
        if let (Some(img), None) = (matched.next(), matched.next()) {
            return Some(PptxMediaRect {
                x: img.x,
                y: img.y,
                width: img.width,
                height: img.height,
            });
        }
    }
    let xfrm = find_tag_blocks(pic_body, "xfrm").into_iter().next()?;
    let b = read_box_from_xfrm(split_block(xfrm).1)?;
    Some(PptxMediaRect {
        x: b.x,
        y: b.y,
        width: b.w,
        height: b.h,
    })
}

fn resolve_pic_clip(
    pic_body: &str,
    media_rels: &HashMap<String, &str>,
    entries: &[ZipEntryMeta],
    defer_media: bool,
    media_sizes: &HashMap<String, u64>,
) -> Option<(String, &'static str, &'static str)> {
    let hint = expected_kind(pic_body);
    let mut tags = Vec::new();
    // Prefer modern p14:media copy before legacy audioFile/videoFile links.
    for tag in ["media", "audioFile", "wavAudioFile", "videoFile", "audioCd"] {
        for blk in find_tag_blocks(pic_body, tag) {
            if tag == "media"
                && find_attr(split_block(blk).0, "r:embed")
                    .or_else(|| find_attr(split_block(blk).0, "r:link"))
                    .is_none()
            {
                continue;
            }
            tags.push(blk);
        }
    }
    for blk in tags {
        let attrs = split_block(blk).0;
        let Some(rid) = find_attr(attrs, "r:embed").or_else(|| find_attr(attrs, "r:link")) else {
            continue;
        };
        let Some(&path) = media_rels.get(rid) else {
            continue;
        };
        let Some(mime) = resolve_clip_mime(path, hint) else {
            continue;
        };
        let Some(entry) = find_entry(entries, path) else {
            continue;
        };
        let actual_size = media_sizes
            .get(&entry.name.to_ascii_lowercase())
            .copied()
            .unwrap_or(entry.uncompressed_size as u64);
        if actual_size == 0 || (!defer_media && actual_size > ZIP_MAX_ENTRY_BYTES as u64) {
            continue;
        }
        let kind = if mime.starts_with("audio/") {
            "audio"
        } else {
            "video"
        };
        return Some((entry.name.clone(), mime, kind));
    }
    None
}

#[must_use]
pub(crate) fn parse_embedded_media(
    slide_xml: &str,
    rels_xml: &str,
    rels: &HashMap<String, SheetRel>,
    entries: &[ZipEntryMeta],
    images: &[PptxImage],
    defer_media: bool,
    media_sizes: &HashMap<String, u64>,
) -> (Vec<PptxEmbeddedMedia>, bool) {
    if !slide_has_media_declaration(slide_xml) {
        return (Vec::new(), false);
    }
    let media_rels = internal_media_rels(rels_xml, rels);
    if media_rels.is_empty() {
        return (Vec::new(), true);
    }
    let mut clips = Vec::new();
    let mut unsupported = false;
    let mut seen_ids = HashSet::new();
    for pic_blk in find_tag_blocks(slide_xml, "pic") {
        let body = split_block(pic_blk).1;
        if !slide_has_media_declaration(body) || is_pptx_node_hidden(body) {
            continue;
        }
        let clip = (clips.len() < MAX_CLIPS_PER_SLIDE)
            .then(|| resolve_pic_clip(body, &media_rels, entries, defer_media, media_sizes))
            .flatten();
        let Some((archive_path, mime_type, kind)) = clip else {
            unsupported = true;
            continue;
        };
        let c_nv_pr = find_tag_blocks(body, "cNvPr")
            .into_iter()
            .next()
            .map_or("", |b| split_block(b).0);
        let raw_id = find_attr(c_nv_pr, "id");
        let id = match raw_id {
            Some(k)
                if !k.is_empty()
                    && k.bytes().all(|b| b.is_ascii_digit())
                    && !seen_ids.contains(k) =>
            {
                k.to_string()
            }
            _ => format!("media-{}", clips.len() + 1),
        };
        seen_ids.insert(id.clone());
        let fallback_name = archive_path.rsplit('/').next().unwrap_or(&id);
        let title: String = find_attr(c_nv_pr, "name")
            .filter(|s| !s.is_empty())
            .unwrap_or(fallback_name)
            .chars()
            .take(160)
            .collect();
        let rect = clip_rect(body, rels, images);
        clips.push(PptxEmbeddedMedia {
            id,
            kind,
            mime_type: mime_type.to_string(),
            title,
            archive_path,
            rect,
        });
    }
    let empty = clips.is_empty();
    (clips, unsupported || empty)
}
