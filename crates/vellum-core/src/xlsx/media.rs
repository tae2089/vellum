//! XLSX media extraction (`xl/media/*`) and unrenderable image warnings (#3874).

use std::collections::{BTreeMap, HashSet};

use crate::xlsx::types::XlsxParseError;
use crate::xlsx::zip::{ZipEntryMeta, ZipReadBudget, read_zip_entry_bytes};

fn is_emf_bytes(b: &[u8]) -> bool {
    b.len() >= 44
        && b[0] == 0x01
        && b[1] == 0x00
        && b[2] == 0x00
        && b[3] == 0x00
        && b[40] == 0x20
        && b[41] == 0x45
        && b[42] == 0x4d
        && b[43] == 0x46
}

fn is_wmf_bytes(b: &[u8]) -> bool {
    if b.len() < 4 {
        return false;
    }
    let placeable = b[0] == 0xd7 && b[1] == 0xcd && b[2] == 0xc6 && b[3] == 0x9a;
    let standard = b[0] == 0x01 && b[1] == 0x00 && b[2] == 0x09 && b[3] == 0x00;
    placeable || standard
}

fn has_png_sig(b: &[u8]) -> bool {
    b.len() >= 24 && b[..8] == [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
}

fn is_renderable_raster(b: &[u8]) -> bool {
    has_png_sig(b)
        || (b.len() >= 3 && b[0] == 0xff && b[1] == 0xd8 && b[2] == 0xff)
        || (b.len() >= 6 && &b[..4] == b"GIF8")
        || (b.len() >= 12 && &b[..4] == b"RIFF" && &b[8..12] == b"WEBP")
        || (b.len() >= 2 && b[0] == 0x42 && b[1] == 0x4d)
}

fn has_ext(path: &str, ext: &str) -> bool {
    std::path::Path::new(path)
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case(ext))
}

fn is_renderable_image(path_lower: &str, bytes: &[u8]) -> bool {
    if has_ext(path_lower, "emf")
        || has_ext(path_lower, "wmf")
        || is_emf_bytes(bytes)
        || is_wmf_bytes(bytes)
    {
        return false;
    }
    has_ext(path_lower, "svg") || is_renderable_raster(bytes)
}

/// Reads all `xl/media/*` archive entries under the shared ZIP decompressed-size budget.
pub fn read_workbook_media(
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    budget: &mut ZipReadBudget,
) -> Result<BTreeMap<String, Vec<u8>>, XlsxParseError> {
    let mut media = BTreeMap::new();
    for entry in entries {
        if entry.name.to_ascii_lowercase().starts_with("xl/media/") {
            let data = read_zip_entry_bytes(bytes, entry, budget)?;
            media.insert(entry.name.clone(), data);
        }
    }
    Ok(media)
}

/// Emits human-readable warnings for missing, EMF/WMF, or corrupt referenced media paths.
pub fn collect_unrenderable_media_warnings(
    referenced_lower: &[String],
    media: &BTreeMap<String, Vec<u8>>,
    warnings: &mut Vec<String>,
) {
    if referenced_lower.is_empty() {
        return;
    }
    let lower_map: BTreeMap<String, &[u8]> = media
        .iter()
        .map(|(k, v)| (k.to_ascii_lowercase(), v.as_slice()))
        .collect();
    let mut seen = HashSet::new();
    for path in referenced_lower {
        if !seen.insert(path.as_str()) {
            continue;
        }
        let Some(&data) = lower_map.get(path.as_str()) else {
            warnings.push(format!("Missing embedded image: {path}"));
            continue;
        };
        if has_ext(path, "emf") || is_emf_bytes(data) {
            warnings.push(format!("Unsupported EMF image format: {path}"));
        } else if has_ext(path, "wmf") || is_wmf_bytes(data) {
            warnings.push(format!("Unsupported WMF image format: {path}"));
        } else if !is_renderable_image(path, data) {
            warnings.push(format!("Corrupt or unsupported image: {path}"));
        }
    }
}
