//! Single-pass surviving glyph/resource usage scanner and `/ToUnicode` CMap pruning.

use std::collections::{BTreeMap, BTreeSet};

use super::cmap_prune::prune_font_entry;
use super::font_metrics::{
    ResolvedResources, extract_glyph_codes, parse_font_metrics, resolve_effective_resources,
};
use super::pdf_obj_scan::resolve_ordered_pages;
use super::pdf_parse::{
    get_dict_value, latin1_to_string, parse_all_refs, parse_ref_num, split_object_stream,
    string_to_latin1, strip_dict_entry,
};
pub(crate) use super::resource_prune::rebuild_reachable_classic_pdf;
use super::resource_prune::{ResFilterOpts, ResPruneCtx, materialize_and_filter_res};
use super::tokenizer::{
    StreamToken, decode_content_stream_bytes, decode_pdf_name, tokenize_content_stream,
};

pub(crate) fn resolve_page_stream_bytes(
    dict_body: &str,
    obj_map: &BTreeMap<u32, String>,
    raw_obj_map: &BTreeMap<u32, Vec<u8>>,
) -> Option<Vec<u8>> {
    let Some(val) = get_dict_value(dict_body, "/Contents") else {
        return Some(Vec::new());
    };
    let refs = if val.starts_with('[') {
        parse_all_refs(&val)
    } else {
        let single = parse_ref_num(&val)?;
        let target = obj_map.get(&single).map_or("", String::as_str).trim();
        if target.starts_with('[') {
            parse_all_refs(target)
        } else {
            vec![single]
        }
    };
    let mut out = Vec::new();
    for id in refs {
        let body = raw_obj_map.get(&id)?;
        let sp = split_object_stream(body)?;
        let dict = latin1_to_string(&body[..sp.dict_end]);
        let dec = decode_content_stream_bytes(&body[sp.data_start..sp.data_end], &dict)?;
        out.extend_from_slice(&dec);
        out.push(b'\n');
    }
    Some(out)
}

#[derive(Default)]
struct ScanState {
    used_by_font: BTreeMap<u32, BTreeSet<u32>>,
    retain_all_fonts: BTreeSet<u32>,
    visited_forms: BTreeSet<u32>,
    page_fonts: BTreeSet<u32>,
    page_x_objects: BTreeSet<u32>,
    page_properties: BTreeSet<u32>,
    all_used_x_objects: BTreeSet<u32>,
    all_used_properties: BTreeSet<u32>,
    page_retain_resources: bool,
}

struct PageRecord {
    obj_num: u32,
    dict_body: String,
    inherited_resources: Option<String>,
    fonts: BTreeSet<u32>,
    x_objects: BTreeSet<u32>,
    properties: BTreeSet<u32>,
    retain_resources: bool,
}

fn mark_retain_all(res: &ResolvedResources, state: &mut ScanState) {
    state.page_retain_resources = true;
    state.retain_all_fonts.extend(res.fonts.values().copied());
    state
        .all_used_x_objects
        .extend(res.x_objects.values().copied());
    state
        .all_used_properties
        .extend(res.properties.values().copied());
}

fn collect_used_codes(
    bytes: &[u8],
    res: &ResolvedResources,
    obj_map: &BTreeMap<u32, String>,
    raw_obj_map: &BTreeMap<u32, Vec<u8>>,
    state: &mut ScanState,
    depth: usize,
) {
    state.page_fonts.extend(res.fonts.values().copied());
    let Some(tokens) = (depth <= 32)
        .then(|| tokenize_content_stream(bytes))
        .flatten()
    else {
        mark_retain_all(res, state);
        return;
    };
    let (mut active_font, mut code_bytes) = (None::<u32>, 1u8);
    let mut ops: Vec<StreamToken> = Vec::new();
    for tok in tokens {
        match tok {
            StreamToken::InlineImage { .. } => ops.clear(),
            StreamToken::Op { raw } => {
                handle_scan_op(
                    &raw,
                    &ops,
                    res,
                    obj_map,
                    raw_obj_map,
                    state,
                    depth,
                    &mut active_font,
                    &mut code_bytes,
                );
                ops.clear();
            }
            other => ops.push(other),
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn handle_scan_op(
    op: &str,
    ops: &[StreamToken],
    res: &ResolvedResources,
    obj_map: &BTreeMap<u32, String>,
    raw_obj_map: &BTreeMap<u32, Vec<u8>>,
    state: &mut ScanState,
    depth: usize,
    active_font: &mut Option<u32>,
    code_bytes: &mut u8,
) {
    match op {
        "Tf" if ops.len() >= 2 => {
            if let Some(StreamToken::Name { raw: n }) = ops.get(ops.len() - 2) {
                *active_font = res.fonts.get(&decode_pdf_name(n)).copied();
                *code_bytes = active_font
                    .and_then(|fid| parse_font_metrics(fid, obj_map, raw_obj_map))
                    .map_or(1, |m| m.code_bytes);
            }
        }
        "Tj" | "TJ" | "'" | "\"" => {
            if let Some(fid) = *active_font
                && let Some(arg) = ops.last()
            {
                let entry = state.used_by_font.entry(fid).or_default();
                match arg {
                    StreamToken::Array { items, .. } if op == "TJ" => {
                        for it in items {
                            if let StreamToken::Literal { bytes, .. }
                            | StreamToken::Hex { bytes, .. } = it
                            {
                                entry.extend(extract_glyph_codes(bytes, *code_bytes));
                            }
                        }
                    }
                    StreamToken::Literal { bytes, .. } | StreamToken::Hex { bytes, .. } => {
                        entry.extend(extract_glyph_codes(bytes, *code_bytes));
                    }
                    _ => {}
                }
            }
        }
        "Do" => {
            if let Some(StreamToken::Name { raw: n }) = ops.last()
                && let Some(&xo_num) = res.x_objects.get(&decode_pdf_name(n))
            {
                state.page_x_objects.insert(xo_num);
                state.all_used_x_objects.insert(xo_num);
                if state.visited_forms.insert(xo_num)
                    && let Some(xo_dict) = obj_map.get(&xo_num)
                    && get_dict_value(xo_dict, "/Subtype").as_deref() == Some("/Form")
                {
                    let form_res = resolve_effective_resources(xo_dict, obj_map, Some(res));
                    let dec = raw_obj_map
                        .get(&xo_num)
                        .and_then(|b| split_object_stream(b).map(|sp| (b, sp)))
                        .and_then(|(b, sp)| {
                            decode_content_stream_bytes(&b[sp.data_start..sp.data_end], xo_dict)
                        });
                    if let Some(d) = dec {
                        collect_used_codes(&d, &form_res, obj_map, raw_obj_map, state, depth + 1);
                    } else {
                        mark_retain_all(&form_res, state);
                    }
                }
            }
        }
        "BDC" | "DP" => {
            if let Some(StreamToken::Name { raw: n }) = ops.last()
                && let Some(&p_num) = res.properties.get(&decode_pdf_name(n))
            {
                state.page_properties.insert(p_num);
                state.all_used_properties.insert(p_num);
            }
        }
        _ => {}
    }
}

pub(crate) struct FontPruneResult {
    pub(crate) affected_pages: Vec<usize>,
    pub(crate) had_pages_resources: bool,
}

fn apply_resource_and_pages_scrub(
    records: &[PageRecord],
    state: &ScanState,
    any_retain_res: bool,
    had_pages_resources: bool,
    ctx: &mut ResPruneCtx<'_>,
) -> BTreeSet<usize> {
    let mut affected = BTreeSet::new();
    for (i, rec) in records.iter().enumerate() {
        let opts = ResFilterOpts {
            inherited_raw: rec.inherited_resources.as_deref(),
            materialize: had_pages_resources,
            filter: !rec.retain_resources,
            used_xo: &rec.x_objects,
            used_pr: &rec.properties,
        };
        if let Some(next_d) = materialize_and_filter_res(&rec.dict_body, &opts, ctx) {
            ctx.raw_obj_map
                .insert(rec.obj_num, string_to_latin1(&next_d));
            ctx.obj_map.insert(rec.obj_num, next_d);
            affected.insert(i);
        }
    }
    if !any_retain_res {
        for &xo_id in &state.visited_forms {
            if let Some(xo_dict) = ctx.obj_map.get(&xo_id).cloned()
                && get_dict_value(&xo_dict, "/Resources").is_some()
            {
                let opts = ResFilterOpts {
                    inherited_raw: None,
                    materialize: false,
                    filter: true,
                    used_xo: &state.all_used_x_objects,
                    used_pr: &state.all_used_properties,
                };
                if let Some(next_d) = materialize_and_filter_res(&xo_dict, &opts, ctx) {
                    ctx.raw_obj_map.insert(xo_id, string_to_latin1(&next_d));
                    ctx.obj_map.insert(xo_id, next_d);
                }
            }
        }
    }
    if had_pages_resources {
        let pages_ids: Vec<u32> = ctx
            .obj_map
            .iter()
            .filter(|(_, d)| {
                get_dict_value(d, "/Type").as_deref() == Some("/Pages")
                    && get_dict_value(d, "/Resources").is_some()
            })
            .map(|(&id, _)| id)
            .collect();
        for id in pages_ids {
            if let Some(dict) = ctx.obj_map.get(&id).cloned() {
                let stripped = strip_dict_entry(&dict, "/Resources").0;
                ctx.raw_obj_map.insert(id, string_to_latin1(&stripped));
                ctx.obj_map.insert(id, stripped);
            }
        }
        affected.extend(0..records.len());
    }
    affected
}

pub(crate) fn prune_font_side_channels(
    root_obj_num: u32,
    target_fonts: &BTreeSet<u32>,
    obj_map: &mut BTreeMap<u32, String>,
    raw_obj_map: &mut BTreeMap<u32, Vec<u8>>,
    next_obj_num: &mut u32,
) -> FontPruneResult {
    if target_fonts.is_empty() {
        return FontPruneResult {
            affected_pages: Vec::new(),
            had_pages_resources: false,
        };
    }
    let mut state = ScanState::default();
    let mut records = Vec::new();
    let mut any_retain_res = false;
    for page in resolve_ordered_pages(root_obj_num, obj_map) {
        state.page_fonts.clear();
        state.page_x_objects.clear();
        state.page_properties.clear();
        state.page_retain_resources = false;
        let inh = page
            .inherited_resources
            .as_deref()
            .map(|r| resolve_effective_resources(&format!("<< /Resources {r} >>"), obj_map, None));
        let res = resolve_effective_resources(&page.dict_body, obj_map, inh.as_ref());
        if let Some(bytes) = resolve_page_stream_bytes(&page.dict_body, obj_map, raw_obj_map) {
            collect_used_codes(&bytes, &res, obj_map, raw_obj_map, &mut state, 0);
        } else {
            mark_retain_all(&res, &mut state);
            state.page_fonts.extend(res.fonts.values().copied());
        }
        any_retain_res |= state.page_retain_resources;
        records.push(PageRecord {
            obj_num: page.obj_num,
            dict_body: page.dict_body,
            inherited_resources: page.inherited_resources,
            fonts: std::mem::take(&mut state.page_fonts),
            x_objects: std::mem::take(&mut state.page_x_objects),
            properties: std::mem::take(&mut state.page_properties),
            retain_resources: state.page_retain_resources,
        });
    }
    let had_pages_resources = obj_map.values().any(|d| {
        get_dict_value(d, "/Type").as_deref() == Some("/Pages")
            && get_dict_value(d, "/Resources").is_some()
    });
    let mut ctx = ResPruneCtx {
        obj_map,
        raw_obj_map,
        next_obj_num,
    };
    let mut affected = apply_resource_and_pages_scrub(
        &records,
        &state,
        any_retain_res,
        had_pages_resources,
        &mut ctx,
    );
    let mut pruned_fonts = BTreeSet::new();
    for &fid in target_fonts {
        if !state.retain_all_fonts.contains(&fid) {
            prune_font_entry(
                fid,
                &state.used_by_font.get(&fid).cloned().unwrap_or_default(),
                &mut ctx,
            );
            pruned_fonts.insert(fid);
        }
    }
    for (i, rec) in records.iter().enumerate() {
        if pruned_fonts.iter().any(|f| rec.fonts.contains(f)) {
            affected.insert(i);
        }
    }
    FontPruneResult {
        affected_pages: affected.into_iter().collect(),
        had_pages_resources,
    }
}
