//! Font dictionary parsing helpers (arrays, boxes, `/Encoding /Differences`,
//! Type 3 `/CharProcs` bboxes, and CID `/W` width ranges).

use std::collections::BTreeMap;

use super::font_metrics::RectBox;
use super::pdf_parse::{
    get_dict_value, latin1_to_string, parse_ref_num, scan_dict_entries, split_object_stream,
    string_to_latin1, tokenize_differences,
};
use super::tokenizer::{
    StreamToken, decode_content_stream_bytes, decode_pdf_name, tokenize_content_stream,
};

pub(crate) fn resolve_dict_text(raw: Option<&str>, obj_map: &BTreeMap<u32, String>) -> String {
    let Some(r) = raw else {
        return String::new();
    };
    parse_ref_num(r)
        .and_then(|id| obj_map.get(&id).cloned())
        .unwrap_or_else(|| r.to_string())
}

pub(crate) fn parse_ref_map(
    raw: Option<&str>,
    obj_map: &BTreeMap<u32, String>,
) -> BTreeMap<String, u32> {
    let mut out = BTreeMap::new();
    let dict = resolve_dict_text(raw, obj_map);
    if !dict.starts_with("<<") {
        return out;
    }
    let bytes = string_to_latin1(&dict);
    for e in scan_dict_entries(&dict) {
        let val = latin1_to_string(&bytes[e.val_start..e.val_end]);
        if let Some(id) = parse_ref_num(&val) {
            out.insert(decode_pdf_name(&e.key), id);
        }
    }
    out
}

pub(crate) fn parse_number_list(raw: Option<&str>, obj_map: &BTreeMap<u32, String>) -> Vec<f64> {
    let text = resolve_dict_text(raw, obj_map);
    let trimmed = text.trim();
    if !trimmed.starts_with('[') {
        return Vec::new();
    }
    let Some(end) = trimmed.rfind(']') else {
        return Vec::new();
    };
    trimmed[1..end]
        .split_whitespace()
        .filter_map(|t| t.parse::<f64>().ok().filter(|v| v.is_finite()))
        .collect()
}

pub(crate) fn parse_box_array(
    raw: Option<&str>,
    obj_map: &BTreeMap<u32, String>,
    fallback: RectBox,
) -> RectBox {
    let nums = parse_number_list(raw, obj_map);
    if nums.len() != 4 {
        return fallback;
    }
    RectBox {
        left: nums[0].min(nums[2]),
        bottom: nums[1].min(nums[3]),
        right: nums[0].max(nums[2]),
        top: nums[1].max(nums[3]),
    }
}

pub(crate) fn parse_encoding_diffs(
    font_dict: &str,
    obj_map: &BTreeMap<u32, String>,
) -> BTreeMap<u32, String> {
    let mut out = BTreeMap::new();
    let enc_dict = resolve_dict_text(get_dict_value(font_dict, "/Encoding").as_deref(), obj_map);
    if !enc_dict.starts_with("<<") {
        return out;
    }
    let diffs_raw = resolve_dict_text(
        get_dict_value(&enc_dict, "/Differences").as_deref(),
        obj_map,
    );
    if !diffs_raw.starts_with('[') {
        return out;
    }
    let Some(end) = diffs_raw.rfind(']') else {
        return out;
    };
    let mut code = 0u32;
    for tok in tokenize_differences(&diffs_raw[1..end]) {
        if let Some(name) = tok.strip_prefix('/') {
            out.insert(code, decode_pdf_name(name));
            code = code.saturating_add(1);
        } else if let Ok(n) = tok.parse::<u32>() {
            code = n;
        }
    }
    out
}

pub(crate) fn compute_charproc_bbox(body: &[u8], fallback: RectBox) -> RectBox {
    let Some(sp) = split_object_stream(body) else {
        return fallback;
    };
    let dict = latin1_to_string(&body[..sp.dict_end]);
    let Some(decoded) = decode_content_stream_bytes(&body[sp.data_start..sp.data_end], &dict)
    else {
        return fallback;
    };
    let Some(tokens) = tokenize_content_stream(&decoded) else {
        return fallback;
    };
    let mut nums = Vec::new();
    for tok in tokens {
        match tok {
            StreamToken::Number { value, .. } => nums.push(value),
            StreamToken::Op { raw } => {
                if raw == "d1" && nums.len() >= 6 {
                    let n = nums.len();
                    let (llx, lly, urx, ury) = (nums[n - 4], nums[n - 3], nums[n - 2], nums[n - 1]);
                    if urx > llx || ury > lly {
                        return RectBox {
                            left: llx.min(urx),
                            bottom: lly.min(ury),
                            right: llx.max(urx),
                            top: lly.max(ury),
                        };
                    }
                }
                nums.clear();
            }
            _ => {}
        }
    }
    fallback
}

fn f64_to_code(v: f64) -> Option<u32> {
    if !v.is_finite() || v < 0.0 || v > f64::from(u32::MAX) {
        return None;
    }
    v.trunc().to_string().parse::<u32>().ok()
}

pub(crate) fn parse_cid_widths(
    raw: Option<&str>,
    obj_map: &BTreeMap<u32, String>,
) -> BTreeMap<u32, f64> {
    let mut widths = BTreeMap::new();
    let text = resolve_dict_text(raw, obj_map);
    let trimmed = text.trim();
    if !trimmed.starts_with('[') {
        return widths;
    }
    let Some(end) = trimmed.rfind(']') else {
        return widths;
    };
    let Some(tokens) = tokenize_content_stream(&string_to_latin1(&trimmed[1..end])) else {
        return widths;
    };
    let mut i = 0usize;
    while i + 1 < tokens.len() {
        let StreamToken::Number { value: start_f, .. } = &tokens[i] else {
            break;
        };
        let Some(start) = f64_to_code(*start_f) else {
            break;
        };
        if let StreamToken::Array { items, .. } = &tokens[i + 1] {
            for (offset, it) in items.iter().enumerate() {
                if let StreamToken::Number { value, .. } = it {
                    widths.insert(start + u32::try_from(offset).unwrap_or(0), *value);
                }
            }
            i += 2;
            continue;
        }
        let end_code = match &tokens[i + 1] {
            StreamToken::Number { value, .. } => f64_to_code(*value).unwrap_or(start),
            _ => start,
        };
        if let Some(StreamToken::Number { value, .. }) = tokens.get(i + 2) {
            for c in start..=end_code {
                widths.insert(c, *value);
            }
        }
        i += 3;
    }
    widths
}

/// Parses ISO 32000-1 `/W2` vertical CID metrics into `cid -> (w1y, vx, vy)`.
pub(crate) fn parse_cid_v_metrics(
    raw: Option<&str>,
    obj_map: &BTreeMap<u32, String>,
) -> BTreeMap<u32, (f64, f64, f64)> {
    let mut out = BTreeMap::new();
    let text = resolve_dict_text(raw, obj_map);
    let trimmed = text.trim();
    if !trimmed.starts_with('[') {
        return out;
    }
    let Some(end) = trimmed.rfind(']') else {
        return out;
    };
    let Some(tokens) = tokenize_content_stream(&string_to_latin1(&trimmed[1..end])) else {
        return out;
    };
    let mut i = 0usize;
    while i + 1 < tokens.len() {
        let StreamToken::Number { value: start_f, .. } = &tokens[i] else {
            break;
        };
        let Some(start) = f64_to_code(*start_f) else {
            break;
        };
        if let StreamToken::Array { items, .. } = &tokens[i + 1] {
            for (g, tri) in items.as_chunks::<3>().0.iter().enumerate() {
                if let (
                    StreamToken::Number { value: w1y, .. },
                    StreamToken::Number { value: vx, .. },
                    StreamToken::Number { value: vy, .. },
                ) = (&tri[0], &tri[1], &tri[2])
                {
                    out.insert(start + u32::try_from(g).unwrap_or(0), (*w1y, *vx, *vy));
                }
            }
            i += 2;
            continue;
        }
        let end_code = match &tokens[i + 1] {
            StreamToken::Number { value, .. } => f64_to_code(*value).unwrap_or(start),
            _ => start,
        };
        if let (
            Some(StreamToken::Number { value: w1y, .. }),
            Some(StreamToken::Number { value: vx, .. }),
            Some(StreamToken::Number { value: vy, .. }),
        ) = (tokens.get(i + 2), tokens.get(i + 3), tokens.get(i + 4))
        {
            for c in start..=end_code {
                out.insert(c, (*w1y, *vx, *vy));
            }
        }
        i += 5;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::super::font_metrics::{measure_glyph_in_page_space, parse_font_metrics};
    use super::*;

    #[test]
    fn uses_individual_glyph_width_and_supports_identity_v() {
        let mut obj_map = BTreeMap::new();
        obj_map.insert(
            10,
            "<< /Type /Font /Subtype /TrueType /FirstChar 65 /Widths [600] /FontDescriptor << /FontBBox [0 -200 1000 800] /Ascent 750 /Descent -250 >> >>".to_string(),
        );
        let tt = parse_font_metrics(10, &obj_map, &BTreeMap::new()).expect("truetype");
        let (w0, bx) = measure_glyph_in_page_space(&tt, 65, [10.0, 0.0, 0.0, 10.0, 0.0, 0.0]);
        assert!((w0 - 0.6).abs() < 1e-6);
        assert!((bx.right - 6.0).abs() < 1e-6 && (bx.top - 7.5).abs() < 1e-6);

        obj_map.insert(
            20,
            "<< /Type /Font /Subtype /Type0 /Encoding /Identity-V /DescendantFonts [21 0 R] >>"
                .to_string(),
        );
        obj_map.insert(
            21,
            "<< /DW 1000 /FontDescriptor << /FontBBox [0 -200 1000 800] >> >>".to_string(),
        );
        assert!(
            parse_font_metrics(20, &obj_map, &BTreeMap::new())
                .expect("id-v")
                .vertical
        );
    }
}
