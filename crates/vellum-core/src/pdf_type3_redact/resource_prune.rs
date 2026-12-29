//! Resource dictionary materialization, `/XObject`/`/Properties` filtering,
//! Type 3 `/CharProcs` pruning, and classic-xref PDF serializer.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;

use super::pdf_obj_scan::compute_reachable;
use super::pdf_parse::{
    get_dict_value, latin1_to_string, parse_ref_num, replace_dict_entry, scan_dict_entries,
    split_object_stream, string_to_latin1, tokenize_differences,
};
use super::tokenizer::decode_pdf_name;

const PDF_HEADER: &[u8] = b"%PDF-1.7\n%\xE2\xE3\xCF\xD3\n";

pub(crate) struct ResPruneCtx<'a> {
    pub(crate) obj_map: &'a mut BTreeMap<u32, String>,
    pub(crate) raw_obj_map: &'a mut BTreeMap<u32, Vec<u8>>,
    pub(crate) next_obj_num: &'a mut u32,
}

pub(crate) fn prune_type3_charprocs(
    font_dict: &str,
    used: &BTreeSet<u32>,
    ctx: &mut ResPruneCtx<'_>,
) -> String {
    let enc_raw = get_dict_value(font_dict, "/Encoding");
    let enc_ref = enc_raw.as_deref().and_then(parse_ref_num);
    let enc_dict = enc_ref
        .and_then(|id| ctx.obj_map.get(&id).cloned())
        .or(enc_raw)
        .unwrap_or_default();
    let Some(diffs_raw) = get_dict_value(&enc_dict, "/Differences") else {
        return font_dict.to_string();
    };
    let (Some(s), Some(e)) = (diffs_raw.find('['), diffs_raw.rfind(']')) else {
        return font_dict.to_string();
    };
    let (mut keep_names, mut kept_diffs) = (BTreeSet::new(), Vec::new());
    let (mut code, mut last_emitted) = (0u32, None::<u32>);
    for tok in tokenize_differences(&diffs_raw[s + 1..e]) {
        if let Some(name) = tok.strip_prefix('/') {
            let c = code;
            code = code.saturating_add(1);
            if used.contains(&c) {
                keep_names.insert(decode_pdf_name(name));
                if last_emitted != Some(c.wrapping_sub(1)) {
                    kept_diffs.push(c.to_string());
                }
                kept_diffs.push(tok.to_string());
                last_emitted = Some(c);
            }
        } else if let Ok(n) = tok.parse::<u32>() {
            code = n;
        }
    }
    let new_enc = replace_dict_entry(
        &enc_dict,
        "/Differences",
        &format!("[{}]", kept_diffs.join(" ")),
    );
    let mut next_font = font_dict.to_string();
    if let Some(id) = enc_ref {
        ctx.raw_obj_map.insert(id, string_to_latin1(&new_enc));
        ctx.obj_map.insert(id, new_enc);
    } else {
        next_font = replace_dict_entry(&next_font, "/Encoding", &new_enc);
    }
    let cp_raw = get_dict_value(&next_font, "/CharProcs");
    let cp_ref = cp_raw.as_deref().and_then(parse_ref_num);
    let cp_dict = cp_ref
        .and_then(|id| ctx.obj_map.get(&id).cloned())
        .or(cp_raw)
        .unwrap_or_default();
    if !cp_dict.starts_with("<<") {
        return next_font;
    }
    let cp_bytes = string_to_latin1(&cp_dict);
    let kept_cp: Vec<String> = scan_dict_entries(&cp_dict)
        .into_iter()
        .filter(|en| keep_names.contains(&decode_pdf_name(&en.key)))
        .map(|en| {
            format!(
                "{} {}",
                en.key,
                latin1_to_string(&cp_bytes[en.val_start..en.val_end]).trim()
            )
        })
        .collect();
    let new_cp = format!("<< {} >>", kept_cp.join(" "));
    if let Some(id) = cp_ref {
        ctx.raw_obj_map.insert(id, string_to_latin1(&new_cp));
        ctx.obj_map.insert(id, new_cp);
        next_font
    } else {
        replace_dict_entry(&next_font, "/CharProcs", &new_cp)
    }
}

fn filter_sub_dict(
    raw: &str,
    used: &BTreeSet<u32>,
    ctx: &mut ResPruneCtx<'_>,
) -> (Option<String>, bool) {
    let dict = parse_ref_num(raw)
        .and_then(|id| ctx.obj_map.get(&id).cloned())
        .unwrap_or_else(|| raw.to_string());
    if !dict.starts_with("<<") {
        return (Some(raw.to_string()), false);
    }
    let bytes = string_to_latin1(&dict);
    let all = scan_dict_entries(&dict);
    let kept: Vec<_> = all
        .iter()
        .filter(|e| {
            parse_ref_num(&latin1_to_string(&bytes[e.val_start..e.val_end]))
                .is_none_or(|id| used.contains(&id))
        })
        .collect();
    if kept.len() == all.len() {
        return (Some(raw.to_string()), false);
    }
    if kept.is_empty() {
        return (None, true);
    }
    let next_sub = format!(
        "<< {} >>",
        kept.iter()
            .map(|e| format!(
                "{} {}",
                e.key,
                latin1_to_string(&bytes[e.val_start..e.val_end]).trim()
            ))
            .collect::<Vec<_>>()
            .join(" ")
    );
    let id = *ctx.next_obj_num;
    *ctx.next_obj_num += 1;
    ctx.raw_obj_map.insert(id, string_to_latin1(&next_sub));
    ctx.obj_map.insert(id, next_sub);
    (Some(format!("{id} 0 R")), true)
}

pub(crate) struct ResFilterOpts<'a> {
    pub(crate) inherited_raw: Option<&'a str>,
    pub(crate) materialize: bool,
    pub(crate) filter: bool,
    pub(crate) used_xo: &'a BTreeSet<u32>,
    pub(crate) used_pr: &'a BTreeSet<u32>,
}

fn format_dict_entries(entries: &BTreeMap<String, String>) -> String {
    format!(
        "<< {} >>",
        entries
            .iter()
            .map(|(k, v)| format!("{k} {v}"))
            .collect::<Vec<_>>()
            .join(" ")
    )
}

fn merge_dict_pair(pd: &str, vd: &str) -> String {
    let mut sub = BTreeMap::new();
    for sd in [pd, vd] {
        let sb = string_to_latin1(sd);
        for se in scan_dict_entries(sd) {
            sub.insert(
                se.key,
                latin1_to_string(&sb[se.val_start..se.val_end])
                    .trim()
                    .to_string(),
            );
        }
    }
    format_dict_entries(&sub)
}

pub(crate) fn materialize_and_filter_res(
    host_dict: &str,
    opts: &ResFilterOpts<'_>,
    ctx: &mut ResPruneCtx<'_>,
) -> Option<String> {
    let own_raw = get_dict_value(host_dict, "/Resources");
    let resolve = |r: Option<&str>| {
        r.and_then(|s| {
            parse_ref_num(s)
                .and_then(|id| ctx.obj_map.get(&id).cloned())
                .or_else(|| Some(s.to_string()))
        })
        .unwrap_or_default()
    };
    let base_dict = resolve(opts.inherited_raw);
    let own_dict = resolve(own_raw.as_deref());
    if own_dict.is_empty() && (!opts.materialize || base_dict.is_empty()) {
        return None;
    }
    let mut entries: BTreeMap<String, String> = BTreeMap::new();
    let srcs: Vec<&str> = if opts.materialize {
        vec![&base_dict, &own_dict]
    } else {
        vec![&own_dict]
    };
    for d in srcs {
        if !d.starts_with("<<") {
            continue;
        }
        let b = string_to_latin1(d);
        for e in scan_dict_entries(d) {
            let val = latin1_to_string(&b[e.val_start..e.val_end])
                .trim()
                .to_string();
            let merged = entries.get(&e.key).and_then(|prev| {
                let (pd, vd) = (resolve(Some(prev)), resolve(Some(&val)));
                (pd.starts_with("<<") && vd.starts_with("<<")).then(|| merge_dict_pair(&pd, &vd))
            });
            entries.insert(e.key, merged.unwrap_or(val));
        }
    }
    let mut changed = opts.materialize && (own_raw.is_none() || !base_dict.is_empty());
    if opts.filter {
        for (key, set) in [("/XObject", opts.used_xo), ("/Properties", opts.used_pr)] {
            if let Some(cur) = entries.get(key).cloned() {
                let (next_val, did) = filter_sub_dict(&cur, set, ctx);
                if did {
                    changed = true;
                    match next_val {
                        Some(v) => {
                            entries.insert(key.to_string(), v);
                        }
                        None => {
                            entries.remove(key);
                        }
                    }
                }
            }
        }
    }
    if !changed {
        return None;
    }
    let next_res = format_dict_entries(&entries);
    let id = *ctx.next_obj_num;
    *ctx.next_obj_num += 1;
    ctx.raw_obj_map.insert(id, string_to_latin1(&next_res));
    ctx.obj_map.insert(id, next_res);
    Some(replace_dict_entry(
        host_dict,
        "/Resources",
        &format!("{id} 0 R"),
    ))
}

pub(crate) fn rebuild_reachable_classic_pdf(
    raw_obj_map: &BTreeMap<u32, Vec<u8>>,
    root_obj_num: u32,
    info_obj_num: u32,
) -> Vec<u8> {
    let reachable = compute_reachable(raw_obj_map, &[root_obj_num, info_obj_num]);
    let mut ids: Vec<u32> = reachable
        .into_iter()
        .filter(|id| raw_obj_map.contains_key(id))
        .collect();
    ids.sort_unstable();
    let mut out = PDF_HEADER.to_vec();
    let mut offsets: BTreeMap<u32, usize> = BTreeMap::new();
    let mut max_id = root_obj_num;
    for id in ids {
        let Some(body) = raw_obj_map.get(&id) else {
            continue;
        };
        max_id = max_id.max(id);
        offsets.insert(id, out.len());
        if let Some(sp) = split_object_stream(body) {
            let stream_data = &body[sp.data_start..sp.data_end];
            let dict = replace_dict_entry(
                &latin1_to_string(&body[..sp.dict_end]),
                "/Length",
                &stream_data.len().to_string(),
            );
            out.extend_from_slice(&string_to_latin1(&format!("{id} 0 obj\n{dict}\nstream\n")));
            out.extend_from_slice(stream_data);
            out.extend_from_slice(b"\nendstream\nendobj\n");
        } else {
            out.extend_from_slice(&string_to_latin1(&format!("{id} 0 obj\n")));
            out.extend_from_slice(body);
            out.extend_from_slice(b"\nendobj\n");
        }
    }
    let xref_offset = out.len();
    let mut xref = format!("xref\n0 {}\n0000000000 65535 f \n", max_id + 1);
    for id in 1..=max_id {
        if let Some(&off) = offsets.get(&id) {
            let _ = writeln!(xref, "{off:010} 00000 n ");
        } else {
            xref.push_str("0000000000 65535 f \n");
        }
    }
    let info_part = if info_obj_num > 0 && offsets.contains_key(&info_obj_num) {
        format!(" /Info {info_obj_num} 0 R")
    } else {
        String::new()
    };
    let _ = write!(
        xref,
        "trailer\n<< /Size {} /Root {root_obj_num} 0 R{info_part} >>\nstartxref\n{xref_offset}\n%%EOF\n",
        max_id + 1
    );
    out.extend_from_slice(xref.as_bytes());
    out
}
