//! Pure-Rust bounded ZIP reader for OOXML (`.xlsx`) archives (#3872).
//! Supports `METHOD_STORED` (0) and `METHOD_DEFLATE` (8) via `crate::zlib_inflate::inflate_raw`.

use crate::xlsx::types::XlsxParseError;
use crate::xlsx::xml_normalize::normalize_office_xml;
use crate::zlib_inflate::inflate_raw;

const EOCD_SIGNATURE: u32 = 0x0605_4b50;
const ZIP64_EOCD_LOCATOR_SIG: u32 = 0x0706_4b50;
const ZIP64_EOCD_SIG: u32 = 0x0606_4b50;
const CD_SIGNATURE: u32 = 0x0201_4b50;
const LFH_SIGNATURE: u32 = 0x0403_4b50;
const ZIP64_EXTRA_ID: u16 = 0x0001;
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

fn read_u64_le(bytes: &[u8], offset: usize) -> Result<u64, XlsxParseError> {
    let slice = bytes
        .get(offset..offset + 8)
        .ok_or_else(|| XlsxParseError::document_open_failed("Truncated ZIP archive."))?;
    Ok(u64::from_le_bytes([
        slice[0], slice[1], slice[2], slice[3], slice[4], slice[5], slice[6], slice[7],
    ]))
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
            let comment_len = usize::from(read_u16_le(bytes, i + 20)?);
            if i.saturating_add(22).saturating_add(comment_len) == bytes.len() {
                return Ok(i);
            }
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

fn read_zip64_extra(
    extra: &[u8],
    uncompressed: &mut usize,
    compressed: &mut usize,
    local_offset: &mut usize,
    need_uncomp: bool,
    need_comp: bool,
    need_offset: bool,
) -> Result<(), XlsxParseError> {
    let mut p = 0usize;
    while p + 4 <= extra.len() {
        let id = u16::from_le_bytes([extra[p], extra[p + 1]]);
        let sz = usize::from(u16::from_le_bytes([extra[p + 2], extra[p + 3]]));
        p += 4;
        let Some(data) = extra.get(p..p + sz) else {
            break;
        };
        if id == ZIP64_EXTRA_ID {
            let mut q = 0usize;
            if need_uncomp && q + 8 <= data.len() {
                *uncompressed = usize::try_from(read_u64_le(data, q)?).map_err(|_| {
                    XlsxParseError::document_open_failed("ZIP64 entry size overflow.")
                })?;
                q += 8;
            }
            if need_comp && q + 8 <= data.len() {
                *compressed = usize::try_from(read_u64_le(data, q)?).map_err(|_| {
                    XlsxParseError::document_open_failed("ZIP64 entry size overflow.")
                })?;
                q += 8;
            }
            if need_offset && q + 8 <= data.len() {
                *local_offset = usize::try_from(read_u64_le(data, q)?).map_err(|_| {
                    XlsxParseError::document_open_failed("ZIP64 entry offset overflow.")
                })?;
            }
            break;
        }
        p += sz;
    }
    Ok(())
}

pub fn list_zip_entries(bytes: &[u8]) -> Result<Vec<ZipEntryMeta>, XlsxParseError> {
    let eocd_offset = find_eocd_offset(bytes)?;
    let mut entry_count = usize::from(read_u16_le(bytes, eocd_offset + 10)?);
    let mut cursor = read_u32_le(bytes, eocd_offset + 16)? as usize;
    if (entry_count == 0xFFFF || cursor == 0xFFFF_FFFF)
        && let Some(loc_off) = eocd_offset.checked_sub(20)
        && read_u32_le(bytes, loc_off)? == ZIP64_EOCD_LOCATOR_SIG
    {
        let z64_off = usize::try_from(read_u64_le(bytes, loc_off + 8)?)
            .map_err(|_| XlsxParseError::document_open_failed("ZIP64 EOCD offset overflow."))?;
        if read_u32_le(bytes, z64_off)? != ZIP64_EOCD_SIG {
            return Err(XlsxParseError::document_open_failed(
                "Invalid ZIP64 EOCD record.",
            ));
        }
        entry_count = usize::try_from(read_u64_le(bytes, z64_off + 32)?)
            .map_err(|_| XlsxParseError::document_open_failed("ZIP64 entry count overflow."))?;
        cursor = usize::try_from(read_u64_le(bytes, z64_off + 48)?)
            .map_err(|_| XlsxParseError::document_open_failed("ZIP64 CD offset overflow."))?;
    }
    let mut entries = Vec::with_capacity(entry_count.min(4096));

    for _ in 0..entry_count {
        if cursor.saturating_add(46) > bytes.len() || read_u32_le(bytes, cursor)? != CD_SIGNATURE {
            return Err(XlsxParseError::document_open_failed(
                "Invalid ZIP central directory entry.",
            ));
        }
        let method = read_u16_le(bytes, cursor + 10)?;
        let raw_comp = read_u32_le(bytes, cursor + 20)?;
        let raw_uncomp = read_u32_le(bytes, cursor + 24)?;
        let mut compressed_size = raw_comp as usize;
        let mut uncompressed_size = raw_uncomp as usize;
        let name_len = usize::from(read_u16_le(bytes, cursor + 28)?);
        let extra_len = usize::from(read_u16_le(bytes, cursor + 30)?);
        let comment_len = usize::from(read_u16_le(bytes, cursor + 32)?);
        let raw_off = read_u32_le(bytes, cursor + 42)?;
        let mut local_header_offset = raw_off as usize;
        let name_start = cursor + 46;
        let name_end = name_start
            .checked_add(name_len)
            .filter(|&end| end <= bytes.len())
            .ok_or_else(|| {
                XlsxParseError::document_open_failed("Invalid ZIP central directory entry.")
            })?;
        let extra_end = name_end
            .checked_add(extra_len)
            .filter(|&end| end <= bytes.len())
            .ok_or_else(|| {
                XlsxParseError::document_open_failed("Invalid ZIP central directory entry.")
            })?;
        if raw_uncomp == 0xFFFF_FFFF || raw_comp == 0xFFFF_FFFF || raw_off == 0xFFFF_FFFF {
            read_zip64_extra(
                &bytes[name_end..extra_end],
                &mut uncompressed_size,
                &mut compressed_size,
                &mut local_header_offset,
                raw_uncomp == 0xFFFF_FFFF,
                raw_comp == 0xFFFF_FFFF,
                raw_off == 0xFFFF_FFFF,
            )?;
        }
        let name = String::from_utf8_lossy(&bytes[name_start..name_end]).into_owned();
        entries.push(ZipEntryMeta {
            name,
            method,
            compressed_size,
            uncompressed_size,
            local_header_offset,
        });
        cursor = extra_end.checked_add(comment_len).ok_or_else(|| {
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
