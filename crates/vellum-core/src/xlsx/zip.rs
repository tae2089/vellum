//! Pure-Rust bounded ZIP reader for OOXML (`.xlsx`) archives (#3872).
//! Supports `METHOD_STORED` (0) and `METHOD_DEFLATE` (8) via `crate::zlib_inflate::inflate_raw`.

use crate::xlsx::types::XlsxParseError;
use crate::xlsx::xml_normalize::normalize_office_xml;
use crate::zlib_inflate::inflate_raw;

const EOCD_SIGNATURE: u32 = 0x0605_4b50;
const CD_SIGNATURE: u32 = 0x0201_4b50;
const LFH_SIGNATURE: u32 = 0x0403_4b50;
const METHOD_STORED: u16 = 0;
const METHOD_DEFLATE: u16 = 8;

pub const ZIP_MAX_ENTRY_BYTES: usize = 32 * 1024 * 1024;
pub const ZIP_MAX_TOTAL_BYTES: usize = 128 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct ZipEntryMeta {
    pub name: String,
    pub method: u16,
    pub compressed_size: usize,
    pub uncompressed_size: usize,
    pub local_header_offset: usize,
}

#[derive(Debug)]
pub struct ZipReadBudget {
    remaining_bytes: usize,
}

impl ZipReadBudget {
    #[must_use]
    pub fn new(max_total_bytes: usize) -> Self {
        Self {
            remaining_bytes: max_total_bytes,
        }
    }

    pub fn consume(&mut self, bytes: usize) -> Result<(), XlsxParseError> {
        if bytes > self.remaining_bytes {
            return Err(XlsxParseError::document_open_failed(format!(
                "ZIP archive exceeds maximum total decompressed size limit ({ZIP_MAX_TOTAL_BYTES} bytes)."
            )));
        }
        self.remaining_bytes -= bytes;
        Ok(())
    }

    #[must_use]
    pub fn entry_limit(&self) -> usize {
        self.remaining_bytes.min(ZIP_MAX_ENTRY_BYTES)
    }
}

fn read_u16_le(bytes: &[u8], offset: usize) -> Result<u16, XlsxParseError> {
    let slice = bytes
        .get(offset..offset + 2)
        .ok_or_else(|| XlsxParseError::document_open_failed("Truncated ZIP archive."))?;
    Ok(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_u32_le(bytes: &[u8], offset: usize) -> Result<u32, XlsxParseError> {
    let slice = bytes
        .get(offset..offset + 4)
        .ok_or_else(|| XlsxParseError::document_open_failed("Truncated ZIP archive."))?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn find_eocd_offset(bytes: &[u8]) -> Result<usize, XlsxParseError> {
    if bytes.len() < 22 {
        return Err(XlsxParseError::document_open_failed(
            "Invalid ZIP archive: EOCD record not found.",
        ));
    }
    let min_offset = bytes.len().saturating_sub(65_557);
    let mut i = bytes.len() - 22;
    loop {
        if read_u32_le(bytes, i)? == EOCD_SIGNATURE {
            return Ok(i);
        }
        if i == min_offset {
            break;
        }
        i -= 1;
    }
    Err(XlsxParseError::document_open_failed(
        "Invalid ZIP archive: EOCD record not found.",
    ))
}

pub fn list_zip_entries(bytes: &[u8]) -> Result<Vec<ZipEntryMeta>, XlsxParseError> {
    let eocd_offset = find_eocd_offset(bytes)?;
    let entry_count = usize::from(read_u16_le(bytes, eocd_offset + 10)?);
    let mut cursor = read_u32_le(bytes, eocd_offset + 16)? as usize;
    let mut entries = Vec::with_capacity(entry_count.min(4096));

    for _ in 0..entry_count {
        if cursor.saturating_add(46) > bytes.len() || read_u32_le(bytes, cursor)? != CD_SIGNATURE {
            return Err(XlsxParseError::document_open_failed(
                "Invalid ZIP central directory entry.",
            ));
        }
        let method = read_u16_le(bytes, cursor + 10)?;
        let compressed_size = read_u32_le(bytes, cursor + 20)? as usize;
        let uncompressed_size = read_u32_le(bytes, cursor + 24)? as usize;
        let name_len = usize::from(read_u16_le(bytes, cursor + 28)?);
        let extra_len = usize::from(read_u16_le(bytes, cursor + 30)?);
        let comment_len = usize::from(read_u16_le(bytes, cursor + 32)?);
        let local_header_offset = read_u32_le(bytes, cursor + 42)? as usize;
        let name_start = cursor + 46;
        let name_end = name_start
            .checked_add(name_len)
            .filter(|&end| end <= bytes.len())
            .ok_or_else(|| {
                XlsxParseError::document_open_failed("Invalid ZIP central directory entry.")
            })?;
        let name = String::from_utf8_lossy(&bytes[name_start..name_end]).into_owned();
        entries.push(ZipEntryMeta {
            name,
            method,
            compressed_size,
            uncompressed_size,
            local_header_offset,
        });
        cursor = name_end
            .checked_add(extra_len)
            .and_then(|v| v.checked_add(comment_len))
            .ok_or_else(|| {
                XlsxParseError::document_open_failed("Invalid ZIP central directory entry.")
            })?;
    }
    Ok(entries)
}

pub fn read_zip_entry_bytes(
    bytes: &[u8],
    entry: &ZipEntryMeta,
    budget: &mut ZipReadBudget,
) -> Result<Vec<u8>, XlsxParseError> {
    let limit = budget.entry_limit();
    if entry.uncompressed_size > limit {
        return Err(XlsxParseError::document_open_failed(format!(
            "ZIP entry exceeds maximum decompressed size limit ({limit} bytes)."
        )));
    }
    let off = entry.local_header_offset;
    if off.saturating_add(30) > bytes.len() || read_u32_le(bytes, off)? != LFH_SIGNATURE {
        return Err(XlsxParseError::document_open_failed(format!(
            "Invalid ZIP local file header for \"{}\".",
            entry.name
        )));
    }
    let name_len = usize::from(read_u16_le(bytes, off + 26)?);
    let extra_len = usize::from(read_u16_le(bytes, off + 28)?);
    let data_start = off
        .checked_add(30)
        .and_then(|v| v.checked_add(name_len))
        .and_then(|v| v.checked_add(extra_len))
        .ok_or_else(|| XlsxParseError::document_open_failed("Invalid ZIP local file header."))?;
    let data_end = data_start
        .checked_add(entry.compressed_size)
        .filter(|&end| end <= bytes.len())
        .ok_or_else(|| XlsxParseError::document_open_failed("Truncated ZIP entry payload."))?;
    let payload = &bytes[data_start..data_end];

    let out = match entry.method {
        METHOD_STORED => {
            if payload.len() > limit {
                return Err(XlsxParseError::document_open_failed(format!(
                    "ZIP entry exceeds maximum decompressed size limit ({limit} bytes)."
                )));
            }
            payload.to_vec()
        }
        METHOD_DEFLATE => inflate_raw(payload, limit).map_err(|msg| {
            XlsxParseError::document_open_failed(format!(
                "Failed to inflate ZIP entry \"{}\": {msg}",
                entry.name
            ))
        })?,
        other => {
            return Err(XlsxParseError::document_open_failed(format!(
                "Unsupported ZIP compression method {other} for \"{}\".",
                entry.name
            )));
        }
    };
    budget.consume(out.len())?;
    Ok(out)
}

/// The byte order mark decides. XML without one still begins with `<`, so a zero byte beside it
/// gives the byte order of UTF-16 (XML 1.0, appendix F).
pub fn decode_xml_bytes(raw: &[u8]) -> String {
    if raw.starts_with(&[0xFF, 0xFE]) || raw.starts_with(&[b'<', 0]) {
        let units: Vec<u16> = raw[if raw[0] == 0xFF { 2 } else { 0 }..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&c| u16::from_le_bytes(c))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    if raw.starts_with(&[0xFE, 0xFF]) || raw.starts_with(&[0, b'<']) {
        let units: Vec<u16> = raw[if raw[0] == 0xFE { 2 } else { 0 }..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&c| u16::from_be_bytes(c))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    let slice = if raw.starts_with(&[0xEF, 0xBB, 0xBF]) {
        &raw[3..]
    } else {
        raw
    };
    String::from_utf8_lossy(slice).into_owned()
}

pub fn read_zip_entry_text(
    bytes: &[u8],
    entry: &ZipEntryMeta,
    budget: &mut ZipReadBudget,
) -> Result<String, XlsxParseError> {
    let raw = read_zip_entry_bytes(bytes, entry, budget)?;
    Ok(normalize_office_xml(decode_xml_bytes(&raw)))
}

#[must_use]
pub fn normalize_zip_path(base: &str, target: &str) -> String {
    if let Some(stripped) = target.strip_prefix('/') {
        return stripped.to_string();
    }
    let mut parts: Vec<&str> = Vec::new();
    for seg in base.split('/').chain(target.split('/')) {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            parts.pop();
        } else {
            parts.push(seg);
        }
    }
    parts.join("/")
}
