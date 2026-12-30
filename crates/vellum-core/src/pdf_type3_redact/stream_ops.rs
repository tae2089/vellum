//! Content-stream state types, exact `TJ` text displacement, and path clipping/filtering.

use std::collections::{BTreeMap, BTreeSet};

use super::font_metrics::{
    FontMetrics, Matrix6, RectBox, TjItem, extract_glyph_codes, format_tj_array,
    measure_glyph_in_page_space, mul_matrix,
};
use super::tokenizer::StreamToken;

pub(crate) struct StreamRewriteContext {
    pub(crate) obj_map: BTreeMap<u32, String>,
    pub(crate) raw_obj_map: BTreeMap<u32, Vec<u8>>,
    pub(crate) next_obj_num: u32,
    pub(crate) boxes: Vec<RectBox>,
    pub(crate) redacted_tokens: Vec<String>,
    pub(crate) font_cache: BTreeMap<u32, Option<FontMetrics>>,
    pub(crate) touched_fonts: BTreeSet<u32>,
    pub(crate) removed_count: usize,
    pub(crate) dropped_text_count: usize,
    pub(crate) dropped_in_form_count: usize,
    pub(crate) modified: bool,
}

impl StreamRewriteContext {
    pub(crate) fn alloc_obj_num(&mut self) -> u32 {
        let id = self.next_obj_num;
        self.next_obj_num = self.next_obj_num.saturating_add(1);
        id
    }
}

#[derive(Debug, Clone)]
pub(crate) struct GraphicsState {
    pub(crate) ctm: Matrix6,
    pub(crate) line_width: f64,
    pub(crate) clip_box: Option<RectBox>,
    pub(crate) font_name: String,
    pub(crate) font_size: f64,
    pub(crate) char_space: f64,
    pub(crate) word_space: f64,
    pub(crate) h_scale: f64,
    pub(crate) leading: f64,
    pub(crate) rise: f64,
}

#[derive(Debug, Clone)]
pub(crate) struct SubPathBuf {
    pub(crate) ops: Vec<String>,
    pub(crate) pts: Vec<(f64, f64)>,
    pub(crate) has_bezier: bool,
    pub(crate) seg_count: usize,
}

#[derive(Debug, Clone)]
pub(crate) struct McFrame {
    pub(crate) out_index: usize,
    pub(crate) props_raw: Option<String>,
    pub(crate) props_name: Option<String>,
    pub(crate) touched: bool,
}

pub(crate) struct RewriteStreamResult {
    pub(crate) bytes: Vec<u8>,
    pub(crate) extra_x_objects: BTreeMap<String, u32>,
    pub(crate) extra_properties: BTreeMap<String, u32>,
    pub(crate) changed: bool,
}

pub(crate) fn format_num(n: f64) -> String {
    let s = format!("{n:.4}");
    let trimmed = s.trim_end_matches('0').trim_end_matches('.');
    if trimmed == "-0" || trimmed.is_empty() {
        "0".to_string()
    } else {
        trimmed.to_string()
    }
}

fn push_adj(items: &mut Vec<TjItem>, val: f64) {
    if let Some(TjItem::Adj(prev)) = items.last_mut() {
        *prev += val;
    } else {
        items.push(TjItem::Adj(val));
    }
}

fn push_code(items: &mut Vec<TjItem>, code: u32) {
    if let Some(TjItem::Codes(codes)) = items.last_mut() {
        codes.push(code);
    } else {
        items.push(TjItem::Codes(vec![code]));
    }
}

/// Matches a glyph when its center falls inside `mask` or their overlap covers
/// at least 25% of the glyph box (avoiding false hits on 1pt-padded neighbors).
fn glyph_box_hits(glyph: RectBox, mask: RectBox) -> bool {
    let cx = f64::midpoint(glyph.left, glyph.right);
    let cy = f64::midpoint(glyph.bottom, glyph.top);
    if cx >= mask.left && cx <= mask.right && cy >= mask.bottom && cy <= mask.top {
        return true;
    }
    let ix = (glyph.right.min(mask.right) - glyph.left.max(mask.left)).max(0.0);
    let iy = (glyph.top.min(mask.top) - glyph.bottom.max(mask.bottom)).max(0.0);
    let inter = ix * iy;
    if inter <= 0.0 {
        return false;
    }
    let area = (glyph.right - glyph.left).max(0.0) * (glyph.top - glyph.bottom).max(0.0);
    area > 0.0 && inter >= area * 0.25
}

pub(crate) fn process_text_array(
    items: &[StreamToken],
    font: &FontMetrics,
    gs: &GraphicsState,
    tm: Matrix6,
    boxes: &[RectBox],
) -> (String, Matrix6, usize) {
    let mut cur_tm = tm;
    let mut dropped = 0usize;
    let mut out_items: Vec<TjItem> = Vec::new();
    let h_factor = gs.h_scale / 100.0;
    let text_scale: Matrix6 = [
        gs.font_size * h_factor,
        0.0,
        0.0,
        gs.font_size,
        0.0,
        gs.rise,
    ];
    let safe_fs = if gs.font_size.abs() > 1e-6 {
        gs.font_size
    } else {
        1.0
    };

    for item in items {
        let bytes = match item {
            StreamToken::Number { value, .. } => {
                if font.vertical {
                    let ty = (-value / 1000.0) * gs.font_size;
                    cur_tm = mul_matrix(cur_tm, [1.0, 0.0, 0.0, 1.0, 0.0, ty]);
                } else {
                    let tx = (-value / 1000.0) * gs.font_size * h_factor;
                    cur_tm = mul_matrix(cur_tm, [1.0, 0.0, 0.0, 1.0, tx, 0.0]);
                }
                push_adj(&mut out_items, *value);
                continue;
            }
            StreamToken::Literal { bytes, .. } | StreamToken::Hex { bytes, .. } => bytes,
            _ => continue,
        };
        for code in extract_glyph_codes(bytes, font.code_bytes) {
            let trm = mul_matrix(gs.ctm, mul_matrix(cur_tm, text_scale));
            let (w0, page_box) = measure_glyph_in_page_space(font, code, trm);
            let hit = boxes.iter().any(|b| glyph_box_hits(page_box, *b));
            let extra_space = gs.char_space + if code == 32 { gs.word_space } else { 0.0 };
            if hit {
                dropped += 1;
                push_adj(&mut out_items, -1000.0 * (w0 + extra_space / safe_fs));
            } else {
                push_code(&mut out_items, code);
            }
            if font.vertical {
                let ty = w0 * gs.font_size + extra_space;
                cur_tm = mul_matrix(cur_tm, [1.0, 0.0, 0.0, 1.0, 0.0, ty]);
            } else {
                let tx = (w0 * gs.font_size + extra_space) * h_factor;
                cur_tm = mul_matrix(cur_tm, [1.0, 0.0, 0.0, 1.0, tx, 0.0]);
            }
        }
    }
    (
        format_tj_array(&out_items, font.code_bytes),
        cur_tm,
        dropped,
    )
}

fn subpath_page_box(sub: &SubPathBuf, ctm: Matrix6, stroke_pad: f64) -> Option<RectBox> {
    if sub.pts.is_empty() {
        return None;
    }
    let (mut min_x, mut min_y) = (f64::INFINITY, f64::INFINITY);
    let (mut max_x, mut max_y) = (f64::NEG_INFINITY, f64::NEG_INFINITY);
    for &(x, y) in &sub.pts {
        let (tx, ty) = (
            ctm[0] * x + ctm[2] * y + ctm[4],
            ctm[1] * x + ctm[3] * y + ctm[5],
        );
        min_x = min_x.min(tx);
        min_y = min_y.min(ty);
        max_x = max_x.max(tx);
        max_y = max_y.max(ty);
    }
    Some(RectBox {
        left: min_x - stroke_pad,
        bottom: min_y - stroke_pad,
        right: max_x + stroke_pad,
        top: max_y + stroke_pad,
    })
}

fn is_structural_subpath(sub: &SubPathBuf, b: RectBox, boxes: &[RectBox]) -> bool {
    let pw = (b.right - b.left).max(0.0);
    let ph = (b.top - b.bottom).max(0.0);
    let area = pw * ph;
    if area <= 0.0 || sub.has_bezier || sub.seg_count > 4 {
        return false;
    }
    let mut covered = 0.0;
    let mut max_box_width = 0.0_f64;
    let mut max_box_height = 0.0_f64;
    for m in boxes {
        let ix = (b.right.min(m.right) - b.left.max(m.left)).max(0.0);
        let iy = (b.top.min(m.top) - b.bottom.max(m.bottom)).max(0.0);
        if ix > 0.0 && iy > 0.0 {
            covered += ix * iy;
            max_box_width = max_box_width.max((m.right - m.left).max(0.0));
            max_box_height = max_box_height.max((m.top - m.bottom).max(0.0));
        }
    }
    let long_vertical = pw <= 3.0 && ph >= max_box_height * 3.0 && ph >= 24.0;
    let long_horizontal = ph <= 3.0 && pw >= max_box_width * 3.0 && pw >= 24.0;
    covered < area * 0.25 && (long_vertical || long_horizontal)
}

fn flush_clip_only_path(
    all_ops: &str,
    subpaths: &[SubPathBuf],
    pending_clip: Option<&str>,
    ctm: Matrix6,
    out: &mut Vec<String>,
) -> Option<RectBox> {
    let Some(clip) = pending_clip else {
        if !all_ops.is_empty() {
            out.push(format!("{all_ops}\nn"));
        }
        return None;
    };
    let mut acc: Option<RectBox> = None;
    for sub in subpaths {
        if let Some(b) = subpath_page_box(sub, ctm, 0.0) {
            acc = Some(match acc {
                None => b,
                Some(a) => RectBox {
                    left: a.left.min(b.left),
                    bottom: a.bottom.min(b.bottom),
                    right: a.right.max(b.right),
                    top: a.top.max(b.top),
                },
            });
        }
    }
    out.push(format!("{all_ops}\n{clip} n"));
    acc
}

pub(crate) fn flush_path(
    op: &str,
    subpaths: &[SubPathBuf],
    pending_clip: Option<&str>,
    gs: &GraphicsState,
    ctx: &mut StreamRewriteContext,
    out: &mut Vec<String>,
) -> (Option<RectBox>, bool) {
    let all_ops = subpaths
        .iter()
        .flat_map(|s| s.ops.iter().map(String::as_str))
        .collect::<Vec<_>>()
        .join("\n");
    if op == "n" {
        return (
            flush_clip_only_path(&all_ops, subpaths, pending_clip, gs.ctm, out),
            false,
        );
    }
    let stroke_pad = if matches!(op, "S" | "s" | "B" | "B*" | "b" | "b*") {
        gs.line_width * 0.5 * gs.ctm[0].hypot(gs.ctm[1])
    } else {
        0.0
    };
    let mut kept = Vec::new();
    let mut dropped = 0usize;
    for sub in subpaths {
        let drop_it = subpath_page_box(sub, gs.ctm, stroke_pad).is_some_and(|b| {
            ctx.boxes.iter().any(|&m| b.intersects(m)) && !is_structural_subpath(sub, b, &ctx.boxes)
        });
        if drop_it {
            dropped += 1;
        } else {
            kept.push(sub);
        }
    }
    if dropped == 0 {
        let prefix = pending_clip.map_or(String::new(), |c| format!("{c} "));
        out.push(format!("{all_ops}\n{prefix}{op}"));
        return (None, false);
    }
    ctx.modified = true;
    ctx.removed_count += dropped;
    if let Some(clip) = pending_clip {
        out.push(format!("{all_ops}\n{clip} n"));
    }
    if !kept.is_empty() {
        let kept_ops = kept
            .iter()
            .flat_map(|s| s.ops.iter().map(String::as_str))
            .collect::<Vec<_>>()
            .join("\n");
        out.push(format!("{kept_ops}\n{op}"));
    }
    (None, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_short_thin_strokes_and_keeps_long_borders() {
        let mask = RectBox {
            left: 10.0,
            bottom: 10.0,
            right: 30.0,
            top: 20.0,
        };
        let short_stroke = SubPathBuf {
            ops: Vec::new(),
            pts: vec![(15.0, 15.0), (25.0, 15.0)],
            has_bezier: false,
            seg_count: 1,
        };
        let short_box = RectBox {
            left: 15.0,
            bottom: 14.5,
            right: 25.0,
            top: 15.5,
        };
        assert!(!is_structural_subpath(&short_stroke, short_box, &[mask]));

        let border = SubPathBuf {
            ops: Vec::new(),
            pts: vec![(0.0, 15.0), (200.0, 15.0)],
            has_bezier: false,
            seg_count: 1,
        };
        let border_box = RectBox {
            left: 0.0,
            bottom: 14.5,
            right: 200.0,
            top: 15.5,
        };
        assert!(is_structural_subpath(&border, border_box, &[mask]));
    }
}
