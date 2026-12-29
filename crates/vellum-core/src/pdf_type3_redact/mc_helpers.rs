//! Marked-content metadata scrubbing, font-metric cache lookup, path buffering, and clip helpers.

use std::collections::BTreeMap;

use super::font_metrics::{FontMetrics, RectBox, ResolvedResources, parse_font_metrics};
use super::pdf_parse::{get_dict_value, string_to_latin1, strip_dict_entry};
use super::stream_ops::{McFrame, StreamRewriteContext, SubPathBuf};
use super::tokenizer::{StreamToken, decode_pdf_text_value};

fn matches_any_token(text: &str, tokens: &[String]) -> bool {
    if text.is_empty() || tokens.is_empty() {
        return false;
    }
    let lower = text.to_lowercase();
    tokens.iter().any(|t| {
        let lt = t.trim().to_lowercase();
        !lt.is_empty() && lower.contains(&lt)
    })
}

pub(crate) fn strip_mc_props_dict(dict: &str) -> String {
    let (d1, _) = strip_dict_entry(dict, "/ActualText");
    let (d2, _) = strip_dict_entry(&d1, "/Alt");
    strip_dict_entry(&d2, "/E").0
}

pub(crate) fn mc_dict_has_secret(dict: &str, tokens: &[String]) -> bool {
    for key in ["/ActualText", "/Alt", "/E"] {
        if let Some(val) = get_dict_value(dict, key)
            && matches_any_token(&decode_pdf_text_value(&val), tokens)
        {
            return true;
        }
    }
    false
}

pub(crate) fn get_font_metrics(
    name: &str,
    resources: &ResolvedResources,
    ctx: &mut StreamRewriteContext,
) -> Option<FontMetrics> {
    let &obj_num = resources.fonts.get(name)?;
    if let Some(cached) = ctx.font_cache.get(&obj_num) {
        return cached.clone();
    }
    let parsed = parse_font_metrics(obj_num, &ctx.obj_map, &ctx.raw_obj_map);
    ctx.font_cache.insert(obj_num, parsed.clone());
    parsed
}

pub(crate) fn push_path_command(
    op: &str,
    operands: &[StreamToken],
    subpaths: &mut Vec<SubPathBuf>,
) {
    let raw = if operands.is_empty() {
        op.to_string()
    } else {
        format!(
            "{} {op}",
            operands
                .iter()
                .map(StreamToken::raw)
                .collect::<Vec<_>>()
                .join(" ")
        )
    };
    let nums: Vec<f64> = operands
        .iter()
        .filter_map(|t| match t {
            StreamToken::Number { value, .. } => Some(*value),
            _ => None,
        })
        .collect();
    if op == "m" || op == "re" || subpaths.is_empty() {
        subpaths.push(SubPathBuf {
            ops: Vec::new(),
            pts: Vec::new(),
            has_bezier: false,
            seg_count: 0,
        });
    }
    if let Some(cur) = subpaths.last_mut() {
        cur.ops.push(raw);
        cur.seg_count += 1;
        if op == "re" && nums.len() >= 4 {
            let (x, y, w, h) = (nums[0], nums[1], nums[2], nums[3]);
            cur.pts
                .extend([(x, y), (x + w, y), (x, y + h), (x + w, y + h)]);
        } else if matches!(op, "c" | "v" | "y") {
            cur.has_bezier = true;
            for pair in nums.as_chunks::<2>().0 {
                cur.pts.push((pair[0], pair[1]));
            }
        } else if nums.len() >= 2 {
            cur.pts.push((nums[0], nums[1]));
        }
    }
}

pub(crate) fn handle_emc(
    frame: Option<McFrame>,
    resources: &ResolvedResources,
    ctx: &mut StreamRewriteContext,
    extra_properties: &mut BTreeMap<String, u32>,
    out: &mut [String],
) -> bool {
    let Some(f) = frame else {
        return false;
    };
    let hit = f.touched
        || f.props_raw
            .as_deref()
            .is_some_and(|raw| mc_dict_has_secret(raw, &ctx.redacted_tokens));
    if !hit {
        return false;
    }
    if let Some(props_raw) = f.props_raw {
        let stripped = strip_mc_props_dict(&props_raw);
        if stripped != props_raw && f.out_index < out.len() {
            out[f.out_index] = out[f.out_index].replace(&props_raw, &stripped);
            return true;
        }
        return false;
    }
    let Some(props_name) = f.props_name else {
        return false;
    };
    let Some(&p_obj_num) = resources.properties.get(&props_name) else {
        return false;
    };
    let Some(p_dict) = ctx.obj_map.get(&p_obj_num).cloned() else {
        return false;
    };
    let stripped = strip_mc_props_dict(&p_dict);
    if stripped == p_dict || f.out_index >= out.len() {
        return false;
    }
    let new_id = ctx.alloc_obj_num();
    ctx.raw_obj_map.insert(new_id, string_to_latin1(&stripped));
    ctx.obj_map.insert(new_id, stripped);
    let alias = format!("Pr_R{new_id}");
    extra_properties.insert(alias.clone(), new_id);
    out[f.out_index] = out[f.out_index].replace(&format!("/{props_name}"), &format!("/{alias}"));
    true
}

pub(crate) fn intersect_clip(current: Option<RectBox>, next: Option<RectBox>) -> Option<RectBox> {
    match (current, next) {
        (c, None) => c,
        (None, Some(n)) => Some(n),
        (Some(c), Some(n)) => Some(RectBox {
            left: c.left.max(n.left),
            bottom: c.bottom.max(n.bottom),
            right: c.right.min(n.right),
            top: c.top.min(n.top),
        }),
    }
}
