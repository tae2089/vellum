//! PDF indirect object scanning, `/ObjStm` expansion, page-tree ordering, and reachability.

use std::collections::{BTreeMap, HashMap, HashSet};

use super::pdf_parse::{
    find_dict_end, find_subslice, get_dict_value, is_delim, is_ws, latin1_to_string,
    parse_all_refs, parse_ref_num, skip_pdf_literal, skip_ws_comments, split_object_stream,
};
use crate::zlib_inflate::{unfilter_png_predictor, zlib_inflate};

const MAX_OBJSTM_INFLATE: usize = 32 * 1024 * 1024;
const MAX_XREF_INFLATE: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone)]
pub(crate) struct ParsedPdf {
    pub(crate) root_obj_num: u32,
    pub(crate) info_obj_num: u32,
    pub(crate) next_obj_num: u32,
    pub(crate) obj_map: BTreeMap<u32, String>,
    pub(crate) raw_obj_map: BTreeMap<u32, Vec<u8>>,
}

#[derive(Debug, Clone)]
pub(crate) struct OrderedPage {
    pub(crate) obj_num: u32,
    pub(crate) dict_body: String,
    pub(crate) inherited_resources: Option<String>,
}

fn trim_bytes(mut b: &[u8]) -> &[u8] {
    while let Some(&first) = b.first() {
        if is_ws(first) {
            b = &b[1..];
        } else {
            break;
        }
    }
    while let Some(&last) = b.last() {
        if is_ws(last) {
            b = &b[..b.len() - 1];
        } else {
            break;
        }
    }
    b
}

fn find_endobj(bytes: &[u8], body_start: usize) -> Option<usize> {
    if let Some(dict_end) = find_dict_end(bytes, body_start, 0) {
        let kw = skip_ws_comments(bytes, dict_end);
        if bytes.get(kw..kw + 6) == Some(b"stream") {
            let s_end = find_subslice(bytes, b"endstream", kw + 6)?;
            return find_subslice(bytes, b"endobj", s_end + 9);
        }
    }
    let mut p = body_start;
    while p < bytes.len() {
        if bytes[p] == b'(' {
            p = skip_pdf_literal(bytes, p)?;
            continue;
        }
        if bytes.get(p..p + 6) == Some(b"endobj")
            && (p == 0 || is_ws(bytes[p - 1]) || is_delim(bytes[p - 1]))
        {
            return Some(p);
        }
        p += 1;
    }
    None
}

fn parse_indirect_objects_map(bytes: &[u8]) -> BTreeMap<u32, Vec<u8>> {
    let mut map = BTreeMap::new();
    let mut i = 0usize;
    while i < bytes.len() {
        let line_start = skip_ws_comments(bytes, i);
        if line_start >= bytes.len() {
            break;
        }
        let mut p = line_start;
        while p < bytes.len() && bytes[p].is_ascii_digit() {
            p += 1;
        }
        if p > line_start {
            let p2 = skip_ws_comments(bytes, p);
            let mut g = p2;
            while g < bytes.len() && bytes[g].is_ascii_digit() {
                g += 1;
            }
            if g > p2 {
                let p3 = skip_ws_comments(bytes, g);
                if bytes.get(p3..p3 + 3) == Some(b"obj")
                    && (p3 + 3 >= bytes.len() || is_ws(bytes[p3 + 3]) || is_delim(bytes[p3 + 3]))
                    && let Ok(num_str) = std::str::from_utf8(&bytes[line_start..p])
                    && let Ok(obj_num) = num_str.parse::<u32>()
                    && let Some(end_obj) = find_endobj(bytes, skip_ws_comments(bytes, p3 + 3))
                {
                    let body =
                        trim_bytes(&bytes[skip_ws_comments(bytes, p3 + 3)..end_obj]).to_vec();
                    map.insert(obj_num, body);
                    i = end_obj + 6;
                    continue;
                }
            }
        }
        i = line_start + 1;
    }
    map
}

fn decode_objstm_entries(body: &[u8]) -> Vec<(u32, Vec<u8>)> {
    let Some(sp) = split_object_stream(body) else {
        return Vec::new();
    };
    let dict = latin1_to_string(&body[..sp.dict_end]);
    if !dict.contains("/ObjStm") {
        return Vec::new();
    }
    let Some(count) = get_dict_value(&dict, "/N").and_then(|v| v.parse::<usize>().ok()) else {
        return Vec::new();
    };
    let Some(first) = get_dict_value(&dict, "/First").and_then(|v| v.parse::<usize>().ok()) else {
        return Vec::new();
    };
    let raw = &body[sp.data_start..sp.data_end];
    let inflated = match get_dict_value(&dict, "/Filter").as_deref() {
        None => raw.to_vec(),
        Some(f) if f.contains("/FlateDecode") => {
            let Ok(mut v) = zlib_inflate(raw, MAX_OBJSTM_INFLATE) else {
                return Vec::new();
            };
            if let Some(dp) = get_dict_value(&dict, "/DecodeParms")
                && let Some(pred) =
                    get_dict_value(&dp, "/Predictor").and_then(|s| s.parse::<u32>().ok())
                && (10..=15).contains(&pred)
                && let Some(cols) =
                    get_dict_value(&dp, "/Columns").and_then(|s| s.parse::<usize>().ok())
                && let Ok(un) = unfilter_png_predictor(&v, cols)
            {
                v = un;
            }
            v
        }
        _ => return Vec::new(),
    };
    if first >= inflated.len() {
        return Vec::new();
    }
    let nums: Vec<usize> = latin1_to_string(&inflated[..first])
        .split_whitespace()
        .filter_map(|t| t.parse().ok())
        .collect();
    if nums.len() < count * 2 {
        return Vec::new();
    }
    let data = &inflated[first..];
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let obj_num = u32::try_from(nums[i * 2]).unwrap_or(0);
        let start = nums[i * 2 + 1];
        let end = if i + 1 < count {
            nums[(i + 1) * 2 + 1]
        } else {
            data.len()
        };
        if obj_num > 0 && start <= end && end <= data.len() {
            out.push((obj_num, trim_bytes(&data[start..end]).to_vec()));
        }
    }
    out
}

fn read_trailer_fields(
    dict: &str,
    encrypted: &mut bool,
    root: &mut u32,
    info: &mut u32,
    max_size: &mut u32,
) {
    if get_dict_value(dict, "/Encrypt").is_some() {
        *encrypted = true;
    }
    if let Some(r) = get_dict_value(dict, "/Root").and_then(|v| parse_ref_num(&v)) {
        *root = r;
    }
    if let Some(inf) = get_dict_value(dict, "/Info").and_then(|v| parse_ref_num(&v)) {
        *info = inf;
    }
    if let Some(sz) = get_dict_value(dict, "/Size").and_then(|v| v.parse::<u32>().ok()) {
        *max_size = (*max_size).max(sz);
    }
}

pub(crate) fn parse_pdf_for_rewrite(pdf_bytes: &[u8]) -> Option<ParsedPdf> {
    let mut raw_obj_map = parse_indirect_objects_map(pdf_bytes);
    let (mut root_obj_num, mut info_obj_num, mut max_size, mut encrypted) =
        (0u32, 0u32, 1u32, false);
    let (mut xref_ids, mut objstm_ids) = (Vec::new(), Vec::new());
    for (&id, body) in &raw_obj_map {
        max_size = max_size.max(id.saturating_add(1));
        if let Some(sp) = split_object_stream(body) {
            let dict = latin1_to_string(&body[..sp.dict_end]);
            match get_dict_value(&dict, "/Type").as_deref() {
                Some("/XRef") => {
                    read_trailer_fields(
                        &dict,
                        &mut encrypted,
                        &mut root_obj_num,
                        &mut info_obj_num,
                        &mut max_size,
                    );
                    xref_ids.push(id);
                }
                Some("/ObjStm") => objstm_ids.push(id),
                _ => {}
            }
        }
    }
    for id in objstm_ids {
        if let Some(body) = raw_obj_map.remove(&id) {
            for (inner_id, inner_body) in decode_objstm_entries(&body) {
                max_size = max_size.max(inner_id.saturating_add(1));
                raw_obj_map.entry(inner_id).or_insert(inner_body);
            }
        }
    }
    for id in xref_ids {
        raw_obj_map.remove(&id);
    }
    let tail_start = pdf_bytes.len().saturating_sub(MAX_XREF_INFLATE.min(65_536));
    let tail = &pdf_bytes[tail_start..];
    let mut search = 0usize;
    while let Some(pos) = find_subslice(tail, b"trailer", search) {
        let d_start = skip_ws_comments(tail, pos + 7);
        let Some(d_end) = find_dict_end(tail, d_start, 0) else {
            break;
        };
        read_trailer_fields(
            &latin1_to_string(&tail[d_start..d_end]),
            &mut encrypted,
            &mut root_obj_num,
            &mut info_obj_num,
            &mut max_size,
        );
        search = d_end;
    }
    if encrypted || root_obj_num == 0 {
        return None;
    }
    let obj_map = raw_obj_map
        .iter()
        .map(|(&id, body)| {
            let s = split_object_stream(body).map_or(body.as_slice(), |sp| &body[..sp.dict_end]);
            (id, latin1_to_string(s))
        })
        .collect();
    Some(ParsedPdf {
        root_obj_num,
        info_obj_num,
        next_obj_num: max_size,
        obj_map,
        raw_obj_map,
    })
}

pub(crate) fn resolve_ordered_pages(
    root_obj_num: u32,
    obj_map: &BTreeMap<u32, String>,
) -> Vec<OrderedPage> {
    let mut out = Vec::new();
    let Some(pages_root) = obj_map
        .get(&root_obj_num)
        .and_then(|c| get_dict_value(c, "/Pages"))
        .and_then(|v| parse_ref_num(&v))
    else {
        return out;
    };
    let mut visited = HashSet::new();
    walk_pages(pages_root, obj_map, None, &mut visited, 0, &mut out);
    out
}

fn walk_pages(
    obj_num: u32,
    obj_map: &BTreeMap<u32, String>,
    inherited_res: Option<&str>,
    visited: &mut HashSet<u32>,
    depth: usize,
    out: &mut Vec<OrderedPage>,
) {
    if depth > 64 || !visited.insert(obj_num) {
        return;
    }
    let Some(dict) = obj_map.get(&obj_num) else {
        return;
    };
    let own_res = get_dict_value(dict, "/Resources");
    let eff_res = own_res.as_deref().or(inherited_res);
    let typ = get_dict_value(dict, "/Type");
    if typ.as_deref() == Some("/Pages")
        || (typ.is_none() && get_dict_value(dict, "/Kids").is_some())
    {
        if let Some(kids_raw) = get_dict_value(dict, "/Kids") {
            let resolved = parse_ref_num(&kids_raw)
                .and_then(|id| obj_map.get(&id))
                .map_or(kids_raw.as_str(), String::as_str);
            for child in parse_all_refs(resolved) {
                walk_pages(child, obj_map, eff_res, visited, depth + 1, out);
            }
        }
        return;
    }
    out.push(OrderedPage {
        obj_num,
        dict_body: dict.trim().to_string(),
        inherited_resources: eff_res.map(ToString::to_string),
    });
}

pub(crate) fn compute_reachable(
    raw_obj_map: &BTreeMap<u32, Vec<u8>>,
    roots: &[u32],
) -> HashSet<u32> {
    let mut visited = HashSet::new();
    let mut queue: Vec<u32> = roots.iter().copied().filter(|&r| r > 0).collect();
    let mut refs_cache: HashMap<u32, Vec<u32>> = HashMap::new();
    while let Some(id) = queue.pop() {
        if !visited.insert(id) {
            continue;
        }
        let Some(body) = raw_obj_map.get(&id) else {
            continue;
        };
        let refs = refs_cache.entry(id).or_insert_with(|| {
            let slice =
                split_object_stream(body).map_or(body.as_slice(), |sp| &body[..sp.dict_end]);
            parse_all_refs(&latin1_to_string(slice))
        });
        for &r in refs.iter() {
            if !visited.contains(&r) {
                queue.push(r);
            }
        }
    }
    visited
}
