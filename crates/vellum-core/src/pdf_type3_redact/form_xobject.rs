//! Form XObject recursive redaction/cloning and Image XObject removal for `Do`.

use std::collections::BTreeMap;

use super::font_metrics::{
    IDENTITY_MATRIX, Matrix6, RectBox, ResolvedResources, mul_matrix, parse_num_list,
    resolve_effective_resources, transform_box,
};
use super::pdf_parse::{
    get_dict_value, parse_ref_num, replace_dict_entry, split_object_stream, string_to_latin1,
    strip_dict_entry,
};
use super::stream_ops::{GraphicsState, RewriteStreamResult, StreamRewriteContext};
use super::tokenizer::{StreamToken, decode_content_stream_bytes, decode_pdf_name};
use crate::zlib_deflate::zlib_deflate;

pub(crate) enum DoOutcome {
    Fail,
    Unchanged,
    Changed,
}

fn patch_sub_resource(
    res_dict: &str,
    key: &str,
    extras: &BTreeMap<String, u32>,
    ctx: &mut StreamRewriteContext,
) -> String {
    if extras.is_empty() {
        return res_dict.to_string();
    }
    let raw = get_dict_value(res_dict, key);
    let base = raw
        .as_deref()
        .and_then(parse_ref_num)
        .and_then(|id| ctx.obj_map.get(&id).cloned())
        .or(raw)
        .unwrap_or_else(|| "<< >>".to_string());
    let additions = extras
        .iter()
        .map(|(k, v)| format!("/{k} {v} 0 R"))
        .collect::<Vec<_>>()
        .join(" ");
    let next_sub = base.rfind(">>").map_or(base.clone(), |pos| {
        format!("{} {additions} {}", &base[..pos], &base[pos..])
    });
    let id = ctx.alloc_obj_num();
    ctx.raw_obj_map.insert(id, string_to_latin1(&next_sub));
    ctx.obj_map.insert(id, next_sub);
    replace_dict_entry(res_dict, key, &format!("{id} 0 R"))
}

fn clone_form_object(
    form_obj_num: u32,
    new_stream: &[u8],
    extra_x_objects: &BTreeMap<String, u32>,
    extra_props: &BTreeMap<String, u32>,
    ctx: &mut StreamRewriteContext,
) -> u32 {
    let old_dict = ctx
        .obj_map
        .get(&form_obj_num)
        .cloned()
        .unwrap_or_else(|| "<< /Type /XObject /Subtype /Form >>".to_string());
    let compressed = zlib_deflate(new_stream);
    let (d1, _) = strip_dict_entry(&old_dict, "/Length");
    let (d2, _) = strip_dict_entry(&d1, "/Filter");
    let (mut next_dict, _) = strip_dict_entry(&d2, "/DecodeParms");
    if !extra_x_objects.is_empty() || !extra_props.is_empty() {
        let res_raw = get_dict_value(&next_dict, "/Resources");
        let mut patched = res_raw
            .as_deref()
            .and_then(parse_ref_num)
            .and_then(|id| ctx.obj_map.get(&id).cloned())
            .or(res_raw)
            .unwrap_or_else(|| "<< >>".to_string());
        patched = patch_sub_resource(&patched, "/XObject", extra_x_objects, ctx);
        patched = patch_sub_resource(&patched, "/Properties", extra_props, ctx);
        let r_id = ctx.alloc_obj_num();
        ctx.raw_obj_map.insert(r_id, string_to_latin1(&patched));
        ctx.obj_map.insert(r_id, patched);
        next_dict = replace_dict_entry(&next_dict, "/Resources", &format!("{r_id} 0 R"));
    }
    next_dict = replace_dict_entry(&next_dict, "/Filter", "/FlateDecode");
    next_dict = replace_dict_entry(&next_dict, "/Length", &compressed.len().to_string());
    let mut body = string_to_latin1(&format!("{next_dict}\nstream\n"));
    body.extend_from_slice(&compressed);
    body.extend_from_slice(b"\nendstream");
    let new_id = ctx.alloc_obj_num();
    ctx.obj_map.insert(new_id, next_dict);
    ctx.raw_obj_map.insert(new_id, body);
    new_id
}

type RecurseFn = fn(
    &[u8],
    &ResolvedResources,
    Matrix6,
    &mut StreamRewriteContext,
    usize,
) -> Option<RewriteStreamResult>;

#[allow(clippy::too_many_arguments)]
pub(crate) fn handle_do_operator(
    operands: &[StreamToken],
    resources: &ResolvedResources,
    gs: &GraphicsState,
    ctx: &mut StreamRewriteContext,
    extra_x_objects: &mut BTreeMap<String, u32>,
    out: &mut Vec<String>,
    depth: usize,
    recurse: RecurseFn,
) -> DoOutcome {
    let Some(StreamToken::Name { raw: name_raw }) = operands.last() else {
        return DoOutcome::Fail;
    };
    let name = decode_pdf_name(name_raw);
    let Some(&xo_num) = resources.x_objects.get(&name) else {
        return DoOutcome::Fail;
    };
    let xo_dict = ctx.obj_map.get(&xo_num).cloned().unwrap_or_default();
    let subtype = get_dict_value(&xo_dict, "/Subtype");
    if subtype.as_deref() == Some("/Image") {
        let img_box = transform_box(
            RectBox {
                left: 0.0,
                bottom: 0.0,
                right: 1.0,
                top: 1.0,
            },
            gs.ctm,
        );
        if ctx.boxes.iter().any(|&b| img_box.intersects(b)) {
            ctx.modified = true;
            ctx.removed_count += 1;
            return DoOutcome::Changed;
        }
        out.push(format!("{name_raw} Do"));
        return DoOutcome::Unchanged;
    }
    if subtype.as_deref() != Some("/Form") {
        out.push(format!("{name_raw} Do"));
        return DoOutcome::Unchanged;
    }
    let mat_nums = parse_num_list(get_dict_value(&xo_dict, "/Matrix").as_deref(), &ctx.obj_map);
    let form_mat = if mat_nums.len() == 6 {
        [
            mat_nums[0],
            mat_nums[1],
            mat_nums[2],
            mat_nums[3],
            mat_nums[4],
            mat_nums[5],
        ]
    } else {
        IDENTITY_MATRIX
    };
    let form_ctm = mul_matrix(gs.ctm, form_mat);
    let bb_nums = parse_num_list(get_dict_value(&xo_dict, "/BBox").as_deref(), &ctx.obj_map);
    let local_bb = if bb_nums.len() == 4 {
        RectBox {
            left: bb_nums[0].min(bb_nums[2]),
            bottom: bb_nums[1].min(bb_nums[3]),
            right: bb_nums[0].max(bb_nums[2]),
            top: bb_nums[1].max(bb_nums[3]),
        }
    } else {
        RectBox {
            left: 0.0,
            bottom: 0.0,
            right: 1e6,
            top: 1e6,
        }
    };
    let page_bb = transform_box(local_bb, form_ctm);
    if !ctx.boxes.iter().any(|&b| page_bb.intersects(b)) {
        out.push(format!("{name_raw} Do"));
        return DoOutcome::Unchanged;
    }
    let Some(xo_body) = ctx.raw_obj_map.get(&xo_num) else {
        return DoOutcome::Fail;
    };
    let Some(sp) = split_object_stream(xo_body) else {
        return DoOutcome::Fail;
    };
    let Some(decoded) = decode_content_stream_bytes(&xo_body[sp.data_start..sp.data_end], &xo_dict)
    else {
        return DoOutcome::Fail;
    };
    let form_res = resolve_effective_resources(&xo_dict, &ctx.obj_map, Some(resources));
    let Some(form_out) = recurse(&decoded, &form_res, form_ctm, ctx, depth + 1) else {
        return DoOutcome::Fail;
    };
    if form_out.changed {
        let new_id = clone_form_object(
            xo_num,
            &form_out.bytes,
            &form_out.extra_x_objects,
            &form_out.extra_properties,
            ctx,
        );
        let alias = format!("Fm_R{new_id}");
        extra_x_objects.insert(alias.clone(), new_id);
        out.push(format!("/{alias} Do"));
        return DoOutcome::Changed;
    }
    out.push(format!("{name_raw} Do"));
    DoOutcome::Unchanged
}
