use std::collections::HashMap;

use super::increment_parse::{get_entry, parse_top_level_dict_entries};
use super::{find_subslice, is_boundary, is_ws, parse_uint};
use crate::pdf_redact_post::stream_filters::decode_pdf_stream;
use crate::pdf_type3_redact::pdf_parse::latin1_to_string;

const MAX_PREV_OBJSTM_INFLATE: usize = 4 * 1024 * 1024;
const MAX_PREV_OBJSTM_COUNT: usize = 4_096;

/// Incremental linear-time index of prior PDF object bodies and trailer `/Root` (#1278).
/// Scans each byte of `prev_pdf` at most once and serves lookups in O(1).
#[derive(Debug, Default)]
pub(super) struct PrevObjectIndex {
    objects: HashMap<u32, (usize, usize)>,
    objstm_objects: HashMap<u32, Vec<u8>>,
    last_trailer_root: Option<(usize, usize)>,
    pub(super) scanned_up_to: usize,
    pub(super) bytes_scanned: usize,
    pub(super) objects_indexed: usize,
    no_endstream_from: Option<usize>,
}

impl PrevObjectIndex {
    pub(super) fn new() -> Self {
        Self::default()
    }

    pub(super) fn build_once(pdf: &[u8]) -> Self {
        let mut index = Self::new();
        index.extend_to(pdf, pdf.len());
        index
    }

    pub(super) fn get_body<'a>(&'a self, pdf: &'a [u8], obj_num: u32) -> Option<&'a [u8]> {
        if let Some(&(start, end)) = self.objects.get(&obj_num) {
            return pdf.get(start..end).map(u8_trim_ascii);
        }
        self.objstm_objects.get(&obj_num).map(|v| u8_trim_ascii(v))
    }

    pub(super) fn last_trailer_root<'a>(&self, pdf: &'a [u8]) -> Option<&'a [u8]> {
        let &(start, end) = self.last_trailer_root.as_ref()?;
        pdf.get(start..end).map(u8_trim_ascii)
    }

    fn skip_non_code(bytes: &[u8], i: usize, limit: usize) -> Option<usize> {
        if bytes[i] == b'%' {
            let mut p = i;
            while p < limit && bytes[p] != b'\n' && bytes[p] != b'\r' {
                p += 1;
            }
            return Some(p);
        }
        if bytes[i] == b'(' {
            let mut depth = 1usize;
            let mut p = i + 1;
            while p < limit && depth > 0 {
                if bytes[p] == b'\\' {
                    p = (p + 2).min(limit);
                    continue;
                }
                if bytes[p] == b'(' {
                    depth += 1;
                } else if bytes[p] == b')' {
                    depth -= 1;
                }
                p += 1;
            }
            return Some(p.min(limit));
        }
        None
    }

    fn find_stream_end(
        &mut self,
        bytes: &[u8],
        stream_kw_pos: usize,
        limit: usize,
    ) -> Option<usize> {
        if stream_kw_pos > 0
            && (bytes[stream_kw_pos - 1].is_ascii_alphanumeric()
                || bytes[stream_kw_pos - 1] == b'/')
        {
            return None;
        }
        let after = stream_kw_pos + b"stream".len();
        let data_start = if bytes.get(after) == Some(&b'\r') && bytes.get(after + 1) == Some(&b'\n')
        {
            after + 2
        } else if bytes.get(after) == Some(&b'\n') || bytes.get(after) == Some(&b'\r') {
            after + 1
        } else {
            return None;
        };
        if data_start >= limit {
            return Some(limit);
        }
        if let Some(fail_pos) = self.no_endstream_from
            && data_start >= fail_pos
        {
            return Some(limit);
        }
        if let Some(end) = find_subslice(&bytes[..limit], b"endstream", data_start) {
            Some((end + b"endstream".len()).min(limit))
        } else {
            self.no_endstream_from = Some(data_start);
            Some(limit)
        }
    }

    fn find_object_end(&mut self, bytes: &[u8], body_start: usize, limit: usize) -> Option<usize> {
        let mut scan = body_start;
        while let Some(end_pos) = find_subslice(&bytes[..limit], b"endobj", scan) {
            if let Some(stream_pos) = find_subslice(&bytes[..end_pos], b"stream", scan)
                && let Some(after_stream) = self.find_stream_end(bytes, stream_pos, limit)
            {
                scan = after_stream;
                continue;
            }
            return Some(end_pos);
        }
        None
    }

    fn try_parse_trailer_root(&mut self, bytes: &[u8], pos: usize, limit: usize) -> Option<usize> {
        if pos > 0 && !is_ws(bytes[pos - 1]) {
            return None;
        }
        if !bytes[pos..limit].starts_with(b"trailer") {
            return None;
        }
        let mut i = pos + 7;
        while i < limit && is_ws(bytes[i]) {
            i += 1;
        }
        if !bytes[i..limit].starts_with(b"<<") {
            return None;
        }
        let slice_end = (i + 4096).min(limit);
        if let Some(root_pos) = find_subslice(&bytes[i..slice_end], b"/Root", 0) {
            let start = {
                let mut r = i + root_pos + 5;
                while r < slice_end && is_ws(bytes[r]) {
                    r += 1;
                }
                r
            };
            if let Some((_, i1)) = parse_uint(&bytes[..slice_end], start) {
                let mut i2 = i1;
                while i2 < slice_end && is_ws(bytes[i2]) {
                    i2 += 1;
                }
                if i2 > i1
                    && let Some((_, i3)) = parse_uint(&bytes[..slice_end], i2)
                {
                    let mut i4 = i3;
                    while i4 < slice_end && is_ws(bytes[i4]) {
                        i4 += 1;
                    }
                    if i4 > i3 && bytes.get(i4) == Some(&b'R') {
                        self.last_trailer_root = Some((start, i4 + 1));
                    }
                }
            }
        }
        Some(i)
    }

    fn try_parse_obj_header(bytes: &[u8], pos: usize, limit: usize) -> Option<(u32, u32, usize)> {
        if pos > 0 && !is_ws(bytes[pos - 1]) {
            return None;
        }
        let (obj_num, i1) = parse_uint(&bytes[..limit], pos)?;
        let mut i2 = i1;
        while i2 < limit && is_ws(bytes[i2]) {
            i2 += 1;
        }
        if i2 == i1 {
            return None;
        }
        let (generation, i3) = parse_uint(&bytes[..limit], i2)?;
        let mut i4 = i3;
        while i4 < limit && is_ws(bytes[i4]) {
            i4 += 1;
        }
        if i4 == i3 || !bytes[i4..limit].starts_with(b"obj") {
            return None;
        }
        if !is_boundary(bytes.get(i4 + 3).copied()) {
            return None;
        }
        Some((obj_num, generation, i4 + 3))
    }

    fn index_special_object(&mut self, pdf: &[u8], body_start: usize, body_end: usize) {
        let Some(body) = pdf.get(body_start..body_end) else {
            return;
        };
        let Some((entries, stream_start)) = parse_top_level_dict_entries(body) else {
            return;
        };
        let Some(obj_type) = get_entry(&entries, b"/Type").map(u8_trim_ascii) else {
            return;
        };
        if obj_type == b"/XRef" {
            if let Some(root_val) = get_entry(&entries, b"/Root").map(u8_trim_ascii) {
                let rel = root_val.as_ptr() as usize - body.as_ptr() as usize;
                let abs_start = body_start + rel;
                let abs_end = abs_start + root_val.len();
                if abs_end <= pdf.len() {
                    self.last_trailer_root = Some((abs_start, abs_end));
                }
            }
            return;
        }
        if obj_type != b"/ObjStm" {
            return;
        }
        let Some(ss) = stream_start else {
            return;
        };
        let dict_str = latin1_to_string(&body[..ss]);
        let count = get_entry(&entries, b"/N")
            .and_then(|v| parse_uint(u8_trim_ascii(v), 0).map(|(n, _)| n as usize));
        let first = get_entry(&entries, b"/First")
            .and_then(|v| parse_uint(u8_trim_ascii(v), 0).map(|(n, _)| n as usize));
        let (Some(count), Some(first)) = (count, first) else {
            return;
        };
        if count == 0 || count > MAX_PREV_OBJSTM_COUNT {
            return;
        }
        let mut raw = &body[ss..];
        if let Some(end) = find_subslice(raw, b"endstream", 0) {
            raw = &raw[..end];
        }
        let raw = raw
            .strip_suffix(b"\r\n")
            .or_else(|| raw.strip_suffix(b"\n"))
            .or_else(|| raw.strip_suffix(b"\r"))
            .unwrap_or(raw);
        let Some(inflated) = decode_pdf_stream(&dict_str, raw, None, MAX_PREV_OBJSTM_INFLATE)
        else {
            return;
        };
        if first > inflated.len() {
            return;
        }
        let header = latin1_to_string(&inflated[..first]);
        let nums: Vec<usize> = header
            .split_whitespace()
            .filter_map(|s| s.parse::<usize>().ok())
            .collect();
        if nums.len() < count.saturating_mul(2) {
            return;
        }
        let data = &inflated[first..];
        for i in 0..count {
            let Ok(obj_num) = u32::try_from(nums[i * 2]) else {
                continue;
            };
            let start = nums[i * 2 + 1];
            let end = if i + 1 < count {
                nums[(i + 1) * 2 + 1]
            } else {
                data.len()
            };
            if obj_num == 0 || start > end || end > data.len() {
                continue;
            }
            self.objects.remove(&obj_num);
            self.objstm_objects
                .insert(obj_num, u8_trim_ascii(&data[start..end]).to_vec());
            self.objects_indexed += 1;
        }
    }

    /// Extends the index up to `limit`, scanning only newly revealed bytes.
    pub(super) fn extend_to(&mut self, pdf: &[u8], limit: usize) {
        let clamped_limit = limit.min(pdf.len());
        if clamped_limit <= self.scanned_up_to {
            return;
        }
        let start = self.scanned_up_to;
        let mut i = start;
        while i < clamped_limit {
            if let Some(next) = Self::skip_non_code(pdf, i, clamped_limit) {
                i = next;
                continue;
            }
            if pdf[i] == b's'
                && pdf[i..clamped_limit].starts_with(b"stream")
                && let Some(end) = self.find_stream_end(pdf, i, clamped_limit)
            {
                i = end;
                continue;
            }
            if pdf[i] == b't'
                && let Some(next) = self.try_parse_trailer_root(pdf, i, clamped_limit)
            {
                i = next;
                continue;
            }
            if pdf[i].is_ascii_digit()
                && let Some((obj_num, generation, body_start)) =
                    Self::try_parse_obj_header(pdf, i, clamped_limit)
            {
                if let Some(body_end) = self.find_object_end(pdf, body_start, clamped_limit) {
                    if generation == 0 {
                        self.objstm_objects.remove(&obj_num);
                        self.objects.insert(obj_num, (body_start, body_end));
                        self.objects_indexed += 1;
                        self.index_special_object(pdf, body_start, body_end);
                    }
                    i = (body_end + b"endobj".len()).min(clamped_limit);
                    continue;
                }
                i = body_start;
                continue;
            }
            i += 1;
        }
        self.bytes_scanned = self.bytes_scanned.saturating_add(clamped_limit - start);
        self.scanned_up_to = clamped_limit;
    }
}

fn u8_trim_ascii(slice: &[u8]) -> &[u8] {
    slice.trim_ascii()
}
