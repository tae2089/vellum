//! `/ToUnicode` CMap expansion and surviving-glyph pruning for Type 3/Type 0 fonts.

use std::collections::BTreeSet;

use super::pdf_parse::{
    get_dict_value, latin1_to_string, parse_ref_num, replace_dict_entry, split_object_stream,
    string_to_latin1, strip_dict_entry,
};
use super::resource_prune::{ResPruneCtx, prune_type3_charprocs};
use super::tokenizer::decode_content_stream_bytes;
use crate::zlib_deflate::zlib_deflate;

fn expand_cmap_entries(text: &str) -> Vec<(u32, String, String)> {
    let mut toks = Vec::new();
    let bytes = text.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
                i += 1;
            }
        } else if bytes[i] == b'<' {
            let Some(rel) = bytes[i + 1..].iter().position(|&b| b == b'>') else {
                break;
            };
            let hex: String = bytes[i + 1..i + 1 + rel]
                .iter()
                .filter(|b| !b.is_ascii_whitespace())
                .map(|&b| char::from(b).to_ascii_uppercase())
                .collect();
            toks.push(format!("<{hex}>"));
            i = i + 2 + rel;
        } else if bytes[i] == b'[' || bytes[i] == b']' {
            toks.push(char::from(bytes[i]).to_string());
            i += 1;
        } else if bytes[i].is_ascii_alphabetic() {
            let s = i;
            while i < bytes.len() && bytes[i].is_ascii_alphanumeric() {
                i += 1;
            }
            if matches!(
                &text[s..i],
                "beginbfchar" | "endbfchar" | "beginbfrange" | "endbfrange"
            ) {
                toks.push(text[s..i].to_string());
            }
        } else {
            i += 1;
        }
    }
    let strip_h = |s: &str| s.trim_start_matches('<').trim_end_matches('>').to_string();
    let (mut out, mut k) = (Vec::new(), 0usize);
    while k < toks.len() {
        match toks[k].as_str() {
            "beginbfchar" => {
                k += 1;
                while k + 1 < toks.len() && !toks[k].starts_with("end") {
                    let (src, dst) = (strip_h(&toks[k]), strip_h(&toks[k + 1]));
                    if let Ok(code) = u32::from_str_radix(&src, 16) {
                        out.push((code, src, dst));
                    }
                    k += 2;
                }
            }
            "beginbfrange" => {
                k += 1;
                while k + 2 < toks.len() && !toks[k].starts_with("end") {
                    let (s_hex, e_hex, target) =
                        (strip_h(&toks[k]), strip_h(&toks[k + 1]), &toks[k + 2]);
                    k += 3;
                    let (Ok(start), Ok(end)) = (
                        u32::from_str_radix(&s_hex, 16),
                        u32::from_str_radix(&e_hex, 16),
                    ) else {
                        continue;
                    };
                    if target == "[" {
                        for c in start..=end {
                            if k >= toks.len() || toks[k] == "]" {
                                break;
                            }
                            out.push((
                                c,
                                format!("{c:0width$X}", width = s_hex.len()),
                                strip_h(&toks[k]),
                            ));
                            k += 1;
                        }
                        if toks.get(k).map(String::as_str) == Some("]") {
                            k += 1;
                        }
                    } else if let Ok(base) = u32::from_str_radix(&strip_h(target), 16) {
                        let t_hex = strip_h(target);
                        for c in start..=end {
                            out.push((
                                c,
                                format!("{c:0width$X}", width = s_hex.len()),
                                format!(
                                    "{val:0width$X}",
                                    val = base + (c - start),
                                    width = t_hex.len()
                                ),
                            ));
                        }
                    }
                }
            }
            _ => k += 1,
        }
    }
    out
}

fn build_pruned_cmap(entries: &[(u32, String, String)], code_bytes: u8) -> String {
    let mut lines = vec![
        "/CIDInit /ProcSet findresource begin".to_string(),
        "12 dict begin".to_string(),
        "begincmap".to_string(),
        "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def".to_string(),
        "/CMapName /Adobe-Identity-UCS def".to_string(),
        "/CMapType 2 def".to_string(),
        "1 begincodespacerange".to_string(),
        if code_bytes == 2 {
            "<0000> <FFFF>"
        } else {
            "<00> <FF>"
        }
        .to_string(),
        "endcodespacerange".to_string(),
    ];
    for chunk in entries.chunks(100) {
        lines.push(format!("{} beginbfchar", chunk.len()));
        for (_, src, dst) in chunk {
            lines.push(format!("<{src}> <{dst}>"));
        }
        lines.push("endbfchar".to_string());
    }
    lines.extend(
        [
            "endcmap",
            "CMapName currentdict /CMap defineresource pop",
            "end",
            "end",
        ]
        .into_iter()
        .map(ToString::to_string),
    );
    lines.join("\n")
}

pub(crate) fn prune_font_entry(font_id: u32, used: &BTreeSet<u32>, ctx: &mut ResPruneCtx<'_>) {
    let Some(dict) = ctx.obj_map.get(&font_id).cloned() else {
        return;
    };
    let mut next_dict = dict.clone();
    if let Some(tu_ref) = get_dict_value(&dict, "/ToUnicode").and_then(|v| parse_ref_num(&v))
        && let Some(tu_raw) = ctx.raw_obj_map.get(&tu_ref)
        && let Some(sp) = split_object_stream(tu_raw)
        && let Some(dec) = decode_content_stream_bytes(
            &tu_raw[sp.data_start..sp.data_end],
            &latin1_to_string(&tu_raw[..sp.dict_end]),
        )
    {
        let code_bytes = if get_dict_value(&dict, "/Subtype").as_deref() == Some("/Type0") {
            2
        } else {
            1
        };
        let kept: Vec<_> = expand_cmap_entries(&latin1_to_string(&dec))
            .into_iter()
            .filter(|(c, _, _)| used.contains(c))
            .collect();
        if kept.is_empty() {
            next_dict = strip_dict_entry(&next_dict, "/ToUnicode").0;
        } else {
            let comp = zlib_deflate(&string_to_latin1(&build_pruned_cmap(&kept, code_bytes)));
            let new_id = *ctx.next_obj_num;
            *ctx.next_obj_num += 1;
            let hdr = format!("<< /Filter /FlateDecode /Length {} >>", comp.len());
            let mut body = string_to_latin1(&format!("{hdr}\nstream\n"));
            body.extend_from_slice(&comp);
            body.extend_from_slice(b"\nendstream");
            ctx.raw_obj_map.insert(new_id, body);
            ctx.obj_map.insert(new_id, hdr);
            next_dict = replace_dict_entry(&next_dict, "/ToUnicode", &format!("{new_id} 0 R"));
        }
    }
    if get_dict_value(&next_dict, "/Subtype").as_deref() == Some("/Type3") {
        next_dict = prune_type3_charprocs(&next_dict, used, ctx);
    }
    if next_dict != dict {
        ctx.raw_obj_map
            .insert(font_id, string_to_latin1(&next_dict));
        ctx.obj_map.insert(font_id, next_dict);
    }
}
