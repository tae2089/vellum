//! Pure-Rust single-pass multi-page Type 3 PDF content-stream redaction, font/resource
//! pruning, and classic-xref PDF rewrite engine (#3956). Zero `unsafe`.

mod cmap_prune;
mod font_metrics;
mod font_parse_helpers;
mod form_xobject;
mod mc_helpers;
pub(crate) mod pdf_obj_scan;
pub(crate) mod pdf_parse;
mod prune_rebuild;
mod resource_prune;
mod stream_ops;
mod stream_redactor;
pub(crate) mod tokenizer;

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::zlib_deflate::zlib_deflate;
use font_metrics::{FontMetrics, IDENTITY_MATRIX, RectBox, resolve_effective_resources};
use pdf_obj_scan::{OrderedPage, parse_pdf_for_rewrite, resolve_ordered_pages};
use pdf_parse::{
    get_dict_value, parse_all_refs, parse_ref_num, replace_dict_entry, string_to_latin1,
    strip_dict_entry,
};
use prune_rebuild::{
    prune_font_side_channels, rebuild_reachable_classic_pdf, resolve_page_stream_bytes,
};
use stream_ops::StreamRewriteContext;
use stream_redactor::redact_content_stream;

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfRectBox {
    pub left: f64,
    pub bottom: f64,
    pub right: f64,
    pub top: f64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Type3PageTarget {
    pub page_index: usize,
    pub boxes: Vec<PdfRectBox>,
    pub page_tokens: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Type3BatchRedactRequest {
    pub targets: Vec<Type3PageTarget>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Type3PageSucceeded {
    pub page_index: usize,
    pub removed_count: usize,
    pub dropped_text_count: usize,
    pub dropped_in_form_count: usize,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Type3BatchRedactMeta {
    pub succeeded: Vec<Type3PageSucceeded>,
    pub fallback_pages: Vec<usize>,
    pub affected_pages: Vec<usize>,
    pub had_pages_resources: bool,
    pub fallback_content_obj_nums: Vec<u32>,
}

#[derive(Debug, Clone)]
pub struct Type3BatchRedactOutput {
    pub meta: Type3BatchRedactMeta,
    pub pdf_bytes: Vec<u8>,
}

fn build_mask_overlay(boxes: &[RectBox]) -> Vec<u8> {
    let cmds: Vec<String> = boxes
        .iter()
        .map(|b| {
            format!(
                "q 0 0 0 rg {:.4} {:.4} {:.4} {:.4} re f Q",
                b.left,
                b.bottom,
                (b.right - b.left).max(1.0),
                (b.top - b.bottom).max(1.0)
            )
        })
        .collect();
    string_to_latin1(&format!("\nQ\n{}\n", cmds.join("\n")))
}

fn patch_page_resources(
    page_dict: &str,
    inherited_raw: Option<&str>,
    extra_x_objects: &BTreeMap<String, u32>,
    extra_props: &BTreeMap<String, u32>,
    ctx: &mut StreamRewriteContext,
) -> String {
    if extra_x_objects.is_empty() && extra_props.is_empty() {
        return page_dict.to_string();
    }
    let base_raw = get_dict_value(page_dict, "/Resources")
        .or_else(|| inherited_raw.map(ToString::to_string))
        .unwrap_or_else(|| "<< >>".to_string());
    let mut res_dict = parse_ref_num(&base_raw)
        .and_then(|id| ctx.obj_map.get(&id).cloned())
        .unwrap_or(base_raw);
    for (key, extras) in [("/XObject", extra_x_objects), ("/Properties", extra_props)] {
        if extras.is_empty() {
            continue;
        }
        let sub_raw = get_dict_value(&res_dict, key);
        let base_sub = sub_raw
            .as_deref()
            .and_then(parse_ref_num)
            .and_then(|id| ctx.obj_map.get(&id).cloned())
            .or(sub_raw)
            .unwrap_or_else(|| "<< >>".to_string());
        let adds = extras
            .iter()
            .map(|(k, v)| format!("/{k} {v} 0 R"))
            .collect::<Vec<_>>()
            .join(" ");
        let next_sub = base_sub.rfind(">>").map_or(base_sub.clone(), |pos| {
            format!("{} {adds} {}", &base_sub[..pos], &base_sub[pos..])
        });
        let sub_id = ctx.alloc_obj_num();
        ctx.raw_obj_map.insert(sub_id, string_to_latin1(&next_sub));
        ctx.obj_map.insert(sub_id, next_sub);
        res_dict = replace_dict_entry(&res_dict, key, &format!("{sub_id} 0 R"));
    }
    let new_res_id = ctx.alloc_obj_num();
    ctx.raw_obj_map
        .insert(new_res_id, string_to_latin1(&res_dict));
    ctx.obj_map.insert(new_res_id, res_dict);
    replace_dict_entry(page_dict, "/Resources", &format!("{new_res_id} 0 R"))
}

fn collect_fallback_content_ids(
    fallback_pages: &[usize],
    ordered_pages: &[OrderedPage],
    obj_map: &BTreeMap<u32, String>,
) -> Vec<u32> {
    let mut ids = BTreeSet::new();
    for &p in fallback_pages {
        let Some(raw) = ordered_pages
            .get(p)
            .and_then(|m| get_dict_value(&m.dict_body, "/Contents"))
        else {
            continue;
        };
        if raw.starts_with('[') {
            ids.extend(parse_all_refs(&raw));
        } else if let Some(id) = parse_ref_num(&raw) {
            let target = obj_map.get(&id).map_or("", String::as_str).trim();
            if target.starts_with('[') {
                ids.extend(parse_all_refs(target));
            } else {
                ids.insert(id);
            }
        }
    }
    ids.into_iter().collect()
}

struct BatchState {
    obj_map: BTreeMap<u32, String>,
    raw_obj_map: BTreeMap<u32, Vec<u8>>,
    next_obj_num: u32,
    font_cache: BTreeMap<u32, Option<FontMetrics>>,
    all_touched_fonts: BTreeSet<u32>,
}

fn redact_single_page_in_batch(
    target: &Type3PageTarget,
    page_meta: &OrderedPage,
    st: &mut BatchState,
) -> Option<Type3PageSucceeded> {
    let content_bytes =
        resolve_page_stream_bytes(&page_meta.dict_body, &st.obj_map, &st.raw_obj_map)?;
    let boxes: Vec<RectBox> = target
        .boxes
        .iter()
        .map(|b| RectBox {
            left: b.left,
            bottom: b.bottom,
            right: b.right,
            top: b.top,
        })
        .collect();
    let mut ctx = StreamRewriteContext {
        obj_map: st.obj_map.clone(),
        raw_obj_map: st.raw_obj_map.clone(),
        next_obj_num: st.next_obj_num,
        boxes: boxes.clone(),
        redacted_tokens: target.page_tokens.clone(),
        font_cache: std::mem::take(&mut st.font_cache),
        touched_fonts: BTreeSet::new(),
        removed_count: 0,
        dropped_text_count: 0,
        dropped_in_form_count: 0,
        modified: false,
    };
    let inh = page_meta
        .inherited_resources
        .as_deref()
        .map(|r| resolve_effective_resources(&format!("<< /Resources {r} >>"), &ctx.obj_map, None));
    let resources = resolve_effective_resources(&page_meta.dict_body, &ctx.obj_map, inh.as_ref());
    let rewritten = redact_content_stream(&content_bytes, &resources, IDENTITY_MATRIX, &mut ctx, 0);
    st.font_cache = std::mem::take(&mut ctx.font_cache);
    let rw = rewritten?;

    let mut wrapped = b"q\n".to_vec();
    wrapped.extend_from_slice(&rw.bytes);
    wrapped.extend_from_slice(&build_mask_overlay(&boxes));
    let comp = zlib_deflate(&wrapped);
    let new_content_id = ctx.alloc_obj_num();
    let hdr = format!("<< /Filter /FlateDecode /Length {} >>", comp.len());
    let mut body = string_to_latin1(&format!("{hdr}\nstream\n"));
    body.extend_from_slice(&comp);
    body.extend_from_slice(b"\nendstream");
    ctx.raw_obj_map.insert(new_content_id, body);
    ctx.obj_map.insert(new_content_id, hdr);
    let next_page = replace_dict_entry(
        &page_meta.dict_body,
        "/Contents",
        &format!("{new_content_id} 0 R"),
    );
    let next_page = patch_page_resources(
        &next_page,
        page_meta.inherited_resources.as_deref(),
        &rw.extra_x_objects,
        &rw.extra_properties,
        &mut ctx,
    );
    ctx.raw_obj_map
        .insert(page_meta.obj_num, string_to_latin1(&next_page));
    ctx.obj_map.insert(page_meta.obj_num, next_page);

    st.obj_map = ctx.obj_map;
    st.raw_obj_map = ctx.raw_obj_map;
    st.next_obj_num = ctx.next_obj_num;
    st.all_touched_fonts.extend(ctx.touched_fonts);
    Some(Type3PageSucceeded {
        page_index: target.page_index,
        removed_count: ctx.removed_count,
        dropped_text_count: ctx.dropped_text_count,
        dropped_in_form_count: ctx.dropped_in_form_count,
    })
}

fn empty_fallback_output(fallback_pages: Vec<usize>) -> Type3BatchRedactOutput {
    Type3BatchRedactOutput {
        meta: Type3BatchRedactMeta {
            succeeded: Vec::new(),
            fallback_pages,
            affected_pages: Vec::new(),
            had_pages_resources: false,
            fallback_content_obj_nums: Vec::new(),
        },
        pdf_bytes: Vec::new(),
    }
}

/// Redacts multiple Type 3 font pages in a single PDF parse, font/resource prune, and
/// classic-xref rebuild pass. Unsupported pages are returned individually in `fallback_pages`.
pub fn redact_type3_pages_batch(
    pdf_bytes: &[u8],
    req: &Type3BatchRedactRequest,
) -> Result<Type3BatchRedactOutput, String> {
    if req.targets.is_empty() {
        return Ok(empty_fallback_output(Vec::new()));
    }
    let Some(parsed) = parse_pdf_for_rewrite(pdf_bytes) else {
        return Ok(empty_fallback_output(
            req.targets.iter().map(|t| t.page_index).collect(),
        ));
    };
    let (root_obj_num, info_obj_num) = (parsed.root_obj_num, parsed.info_obj_num);
    let ordered_pages = resolve_ordered_pages(root_obj_num, &parsed.obj_map);
    let mut st = BatchState {
        obj_map: parsed.obj_map,
        raw_obj_map: parsed.raw_obj_map,
        next_obj_num: parsed.next_obj_num,
        font_cache: BTreeMap::new(),
        all_touched_fonts: BTreeSet::new(),
    };
    let (mut succeeded, mut fallback_pages) = (Vec::new(), Vec::new());
    for target in &req.targets {
        match ordered_pages
            .get(target.page_index)
            .and_then(|meta| redact_single_page_in_batch(target, meta, &mut st))
        {
            Some(hit) => succeeded.push(hit),
            None => fallback_pages.push(target.page_index),
        }
    }
    if succeeded.is_empty() {
        return Ok(empty_fallback_output(fallback_pages));
    }
    let prune = prune_font_side_channels(
        root_obj_num,
        &st.all_touched_fonts,
        &mut st.obj_map,
        &mut st.raw_obj_map,
        &mut st.next_obj_num,
    );
    let fallback_content_obj_nums =
        collect_fallback_content_ids(&fallback_pages, &ordered_pages, &st.obj_map);
    let out_bytes = rebuild_reachable_classic_pdf(&st.raw_obj_map, root_obj_num, info_obj_num);
    Ok(Type3BatchRedactOutput {
        meta: Type3BatchRedactMeta {
            succeeded,
            fallback_pages,
            affected_pages: prune.affected_pages,
            had_pages_resources: prune.had_pages_resources,
            fallback_content_obj_nums,
        },
        pdf_bytes: out_bytes,
    })
}

/// Strips stale `/Type /Pages /Resources` entries when every `/Type /Page` already has its own
/// materialized `/Resources`, returning `None` if no scrub is needed.
#[must_use]
pub fn scrub_pages_tree_resources(pdf_bytes: &[u8]) -> Option<Vec<u8>> {
    let mut parsed = parse_pdf_for_rewrite(pdf_bytes)?;
    let mut has_pages_res = false;
    for dict in parsed.obj_map.values() {
        let typ = get_dict_value(dict, "/Type");
        let has_res = get_dict_value(dict, "/Resources").is_some();
        if typ.as_deref() == Some("/Pages") && has_res {
            has_pages_res = true;
        } else if typ.as_deref() == Some("/Page") && !has_res {
            return None;
        }
    }
    if !has_pages_res {
        return None;
    }
    let ids: Vec<u32> = parsed
        .obj_map
        .iter()
        .filter(|(_, d)| {
            get_dict_value(d, "/Type").as_deref() == Some("/Pages")
                && get_dict_value(d, "/Resources").is_some()
        })
        .map(|(&id, _)| id)
        .collect();
    for id in ids {
        if let Some(dict) = parsed.obj_map.get(&id).cloned() {
            let stripped = strip_dict_entry(&dict, "/Resources").0;
            parsed.raw_obj_map.insert(id, string_to_latin1(&stripped));
        }
    }
    Some(rebuild_reachable_classic_pdf(
        &parsed.raw_obj_map,
        parsed.root_obj_num,
        parsed.info_obj_num,
    ))
}
