//! Font metrics (`Type3`, `Type1`, `MMType1`, `TrueType`, `Type0` `/Identity-H`),
//! effective `/Resources` resolution, glyph extraction, and page-space measurement.

use std::collections::BTreeMap;

use super::font_parse_helpers::{
    compute_charproc_bbox, parse_box_array, parse_cid_widths, parse_encoding_diffs,
    parse_number_list, parse_ref_map, resolve_dict_text,
};
use super::pdf_parse::{
    get_dict_value, latin1_to_string, parse_all_refs, parse_ref_num, scan_dict_entries,
    string_to_latin1,
};
use super::tokenizer::{decode_pdf_name, serialize_hex_string};

pub(crate) use super::font_parse_helpers::parse_number_list as parse_num_list;

#[derive(Debug, Clone, Copy)]
pub(crate) struct RectBox {
    pub(crate) left: f64,
    pub(crate) bottom: f64,
    pub(crate) right: f64,
    pub(crate) top: f64,
}

impl RectBox {
    pub(crate) fn intersects(self, other: Self) -> bool {
        self.left < other.right
            && self.right > other.left
            && self.bottom < other.top
            && self.top > other.bottom
    }
}

pub(crate) type Matrix6 = [f64; 6];
pub(crate) const IDENTITY_MATRIX: Matrix6 = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

pub(crate) fn mul_matrix(a: Matrix6, b: Matrix6) -> Matrix6 {
    [
        a[0] * b[0] + a[2] * b[1],
        a[1] * b[0] + a[3] * b[1],
        a[0] * b[2] + a[2] * b[3],
        a[1] * b[2] + a[3] * b[3],
        a[0] * b[4] + a[2] * b[5] + a[4],
        a[1] * b[4] + a[3] * b[5] + a[5],
    ]
}

pub(crate) fn transform_box(b: RectBox, m: Matrix6) -> RectBox {
    let corners = [
        (b.left, b.bottom),
        (b.right, b.bottom),
        (b.left, b.top),
        (b.right, b.top),
    ];
    let (mut min_x, mut min_y) = (f64::INFINITY, f64::INFINITY);
    let (mut max_x, mut max_y) = (f64::NEG_INFINITY, f64::NEG_INFINITY);
    for (x, y) in corners {
        let (tx, ty) = (m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]);
        min_x = min_x.min(tx);
        min_y = min_y.min(ty);
        max_x = max_x.max(tx);
        max_y = max_y.max(ty);
    }
    RectBox {
        left: min_x,
        bottom: min_y,
        right: max_x,
        top: max_y,
    }
}

#[derive(Debug, Clone)]
pub(crate) struct FontMetrics {
    pub(crate) obj_num: u32,
    pub(crate) code_bytes: u8,
    pub(crate) is_type3: bool,
    pub(crate) vertical: bool,
    pub(crate) font_matrix: Matrix6,
    pub(crate) default_bbox: RectBox,
    pub(crate) ascent: f64,
    pub(crate) descent: f64,
    pub(crate) widths: BTreeMap<u32, f64>,
    pub(crate) default_width: f64,
    pub(crate) default_vy: f64,
    pub(crate) default_w1y: f64,
    pub(crate) v_metrics: BTreeMap<u32, (f64, f64, f64)>,
    pub(crate) code_to_glyph: BTreeMap<u32, String>,
    pub(crate) glyph_boxes: BTreeMap<String, RectBox>,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct ResolvedResources {
    pub(crate) fonts: BTreeMap<String, u32>,
    pub(crate) x_objects: BTreeMap<String, u32>,
    pub(crate) properties: BTreeMap<String, u32>,
}

pub(crate) fn resolve_effective_resources(
    dict_body: &str,
    obj_map: &BTreeMap<u32, String>,
    parent: Option<&ResolvedResources>,
) -> ResolvedResources {
    let mut out = parent.cloned().unwrap_or_default();
    let res_dict = resolve_dict_text(get_dict_value(dict_body, "/Resources").as_deref(), obj_map);
    if res_dict.starts_with("<<") {
        out.fonts.extend(parse_ref_map(
            get_dict_value(&res_dict, "/Font").as_deref(),
            obj_map,
        ));
        out.x_objects.extend(parse_ref_map(
            get_dict_value(&res_dict, "/XObject").as_deref(),
            obj_map,
        ));
        out.properties.extend(parse_ref_map(
            get_dict_value(&res_dict, "/Properties").as_deref(),
            obj_map,
        ));
    }
    out
}

fn parse_type3_metrics(
    obj_num: u32,
    dict: &str,
    obj_map: &BTreeMap<u32, String>,
    raw_obj_map: &BTreeMap<u32, Vec<u8>>,
) -> FontMetrics {
    let fm = parse_number_list(get_dict_value(dict, "/FontMatrix").as_deref(), obj_map);
    let font_matrix = if fm.len() == 6 {
        [fm[0], fm[1], fm[2], fm[3], fm[4], fm[5]]
    } else {
        [0.001, 0.0, 0.0, 0.001, 0.0, 0.0]
    };
    let default_bbox = parse_box_array(
        get_dict_value(dict, "/FontBBox").as_deref(),
        obj_map,
        RectBox {
            left: 0.0,
            bottom: 0.0,
            right: 1000.0,
            top: 1000.0,
        },
    );
    let first_char = get_dict_value(dict, "/FirstChar")
        .and_then(|v| v.parse::<u32>().ok())
        .unwrap_or(0);
    let mut widths = BTreeMap::new();
    for (i, w) in parse_number_list(get_dict_value(dict, "/Widths").as_deref(), obj_map)
        .into_iter()
        .enumerate()
    {
        widths.insert(first_char + u32::try_from(i).unwrap_or(0), w);
    }
    let code_to_glyph = parse_encoding_diffs(dict, obj_map);
    let mut glyph_boxes = BTreeMap::new();
    let cp_dict = resolve_dict_text(get_dict_value(dict, "/CharProcs").as_deref(), obj_map);
    if cp_dict.starts_with("<<") {
        let bytes = string_to_latin1(&cp_dict);
        for e in scan_dict_entries(&cp_dict) {
            let val = latin1_to_string(&bytes[e.val_start..e.val_end]);
            if let Some(proc_ref) = parse_ref_num(&val)
                && let Some(proc_body) = raw_obj_map.get(&proc_ref)
            {
                glyph_boxes.insert(
                    decode_pdf_name(&e.key),
                    compute_charproc_bbox(proc_body, default_bbox),
                );
            }
        }
    }
    FontMetrics {
        obj_num,
        code_bytes: 1,
        is_type3: true,
        vertical: false,
        font_matrix,
        default_bbox,
        ascent: default_bbox.top,
        descent: default_bbox.bottom,
        widths,
        default_width: 0.0,
        default_vy: 880.0,
        default_w1y: -1000.0,
        v_metrics: BTreeMap::new(),
        code_to_glyph,
        glyph_boxes,
    }
}

fn parse_ascent_descent(fd_dict: &str, bbox: RectBox) -> (f64, f64) {
    let ascent = get_dict_value(fd_dict, "/Ascent")
        .and_then(|v| v.parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(bbox.top);
    let descent = get_dict_value(fd_dict, "/Descent")
        .and_then(|v| v.parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v < 0.0)
        .unwrap_or(bbox.bottom);
    (ascent, descent)
}

pub(crate) fn parse_font_metrics(
    obj_num: u32,
    obj_map: &BTreeMap<u32, String>,
    raw_obj_map: &BTreeMap<u32, Vec<u8>>,
) -> Option<FontMetrics> {
    let dict = obj_map.get(&obj_num)?;
    match get_dict_value(dict, "/Subtype")?.as_str() {
        "/Type3" => Some(parse_type3_metrics(obj_num, dict, obj_map, raw_obj_map)),
        "/Type0" => {
            let vertical = match get_dict_value(dict, "/Encoding")?.trim() {
                "/Identity-H" => false,
                "/Identity-V" => true,
                _ => return None,
            };
            let desc_raw =
                resolve_dict_text(get_dict_value(dict, "/DescendantFonts").as_deref(), obj_map);
            let desc_dict = obj_map.get(&parse_all_refs(&desc_raw).into_iter().next()?)?;
            let default_width = get_dict_value(desc_dict, "/DW")
                .and_then(|v| v.parse::<f64>().ok())
                .unwrap_or(1000.0);
            let widths = parse_cid_widths(get_dict_value(desc_dict, "/W").as_deref(), obj_map);
            let dw2 = parse_number_list(get_dict_value(desc_dict, "/DW2").as_deref(), obj_map);
            let default_vy = dw2.first().copied().unwrap_or(880.0);
            let default_w1y = dw2.get(1).copied().unwrap_or(-1000.0);
            let v_metrics = super::font_parse_helpers::parse_cid_v_metrics(
                get_dict_value(desc_dict, "/W2").as_deref(),
                obj_map,
            );
            let fd_dict = resolve_dict_text(
                get_dict_value(desc_dict, "/FontDescriptor").as_deref(),
                obj_map,
            );
            let default_bbox = parse_box_array(
                get_dict_value(&fd_dict, "/FontBBox").as_deref(),
                obj_map,
                RectBox {
                    left: 0.0,
                    bottom: -200.0,
                    right: 1000.0,
                    top: 800.0,
                },
            );
            let (ascent, descent) = parse_ascent_descent(&fd_dict, default_bbox);
            Some(FontMetrics {
                obj_num,
                code_bytes: 2,
                is_type3: false,
                vertical,
                font_matrix: [0.001, 0.0, 0.0, 0.001, 0.0, 0.0],
                default_bbox,
                ascent,
                descent,
                widths,
                default_width,
                default_vy,
                default_w1y,
                v_metrics,
                code_to_glyph: BTreeMap::new(),
                glyph_boxes: BTreeMap::new(),
            })
        }
        "/Type1" | "/MMType1" | "/TrueType" => {
            let first_char = get_dict_value(dict, "/FirstChar")
                .and_then(|v| v.parse::<u32>().ok())
                .unwrap_or(0);
            let mut widths = BTreeMap::new();
            for (i, w) in parse_number_list(get_dict_value(dict, "/Widths").as_deref(), obj_map)
                .into_iter()
                .enumerate()
            {
                widths.insert(first_char + u32::try_from(i).unwrap_or(0), w);
            }
            let fd_dict =
                resolve_dict_text(get_dict_value(dict, "/FontDescriptor").as_deref(), obj_map);
            let default_bbox = parse_box_array(
                get_dict_value(&fd_dict, "/FontBBox").as_deref(),
                obj_map,
                RectBox {
                    left: 0.0,
                    bottom: -200.0,
                    right: 500.0,
                    top: 800.0,
                },
            );
            let (ascent, descent) = parse_ascent_descent(&fd_dict, default_bbox);
            Some(FontMetrics {
                obj_num,
                code_bytes: 1,
                is_type3: false,
                vertical: false,
                font_matrix: [0.001, 0.0, 0.0, 0.001, 0.0, 0.0],
                default_bbox,
                ascent,
                descent,
                widths,
                default_width: 500.0,
                default_vy: 880.0,
                default_w1y: -1000.0,
                v_metrics: BTreeMap::new(),
                code_to_glyph: BTreeMap::new(),
                glyph_boxes: BTreeMap::new(),
            })
        }
        _ => None,
    }
}

pub(crate) fn extract_glyph_codes(bytes: &[u8], code_bytes: u8) -> Vec<u32> {
    if code_bytes == 2 {
        bytes
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u32::from(u16::from_be_bytes([c[0], c[1]])))
            .collect()
    } else {
        bytes.iter().map(|&b| u32::from(b)).collect()
    }
}

pub(crate) fn measure_glyph_in_page_space(
    font: &FontMetrics,
    code: u32,
    trm: Matrix6,
) -> (f64, RectBox) {
    let raw_w = font
        .widths
        .get(&code)
        .copied()
        .unwrap_or(font.default_width);
    let w0 = if font.vertical {
        font.v_metrics.get(&code).map_or(font.default_w1y, |m| m.0) * font.font_matrix[3]
    } else {
        raw_w * font.font_matrix[0]
    };
    let local = if font.is_type3 {
        font.code_to_glyph
            .get(&code)
            .and_then(|name| font.glyph_boxes.get(name))
            .copied()
            .unwrap_or(font.default_bbox)
    } else if font.vertical {
        let (w1y, vx, vy) = font.v_metrics.get(&code).copied().unwrap_or((
            font.default_w1y,
            raw_w * 0.5,
            font.default_vy,
        ));
        RectBox {
            left: -vx,
            bottom: w1y.min(0.0) - vy * 0.0,
            right: (raw_w - vx).max(1.0 - vx),
            top: w1y.max(0.0).max(vy - 880.0),
        }
    } else {
        RectBox {
            left: 0.0,
            bottom: font.descent.min(font.ascent),
            right: raw_w.max(1.0),
            top: font.ascent.max(font.descent),
        }
    };
    (w0, transform_box(local, mul_matrix(trm, font.font_matrix)))
}

pub(crate) enum TjItem {
    Codes(Vec<u32>),
    Adj(f64),
}

pub(crate) fn format_tj_array(items: &[TjItem], code_bytes: u8) -> String {
    let mut parts = Vec::with_capacity(items.len());
    for item in items {
        match item {
            TjItem::Adj(v) if v.abs() > 1e-4 => {
                parts.push(
                    format!("{v:.4}")
                        .trim_end_matches('0')
                        .trim_end_matches('.')
                        .to_string(),
                );
            }
            TjItem::Adj(_) => {}
            TjItem::Codes(codes) => {
                let mut bytes = Vec::with_capacity(codes.len() * usize::from(code_bytes));
                for &c in codes {
                    if code_bytes == 2 {
                        bytes.extend_from_slice(&((c & 0xffff) as u16).to_be_bytes());
                    } else {
                        bytes.push((c & 0xff) as u8);
                    }
                }
                parts.push(serialize_hex_string(&bytes));
            }
        }
    }
    format!("[{}] TJ", parts.join(" "))
}
