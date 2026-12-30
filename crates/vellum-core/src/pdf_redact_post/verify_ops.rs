//! Content-stream string/operator and dictionary string extraction for redaction verification.
//! Skips `%` comments and `BI..ID..EI` inline images and tracks `q`/`Q` font state (#4047).

use std::collections::BTreeMap;

use crate::pdf_type3_redact::pdf_parse::{latin1_to_string, string_to_latin1};
use crate::pdf_type3_redact::tokenizer::{StreamToken, tokenize_content_stream};

use super::dict_scan::{dict_value_slice, scan_dict_spans};
use super::text_scrub::decode_pdf_metadata_string;
use super::verify_cmap::{FontRegistry, decode_with_cmap, push_hex_candidates};

fn read_balanced_literal_end(bytes: &[u8], start: usize) -> usize {
    let mut i = start + 1;
    let mut depth = 1usize;
    while i < bytes.len() && depth > 0 {
        match bytes[i] {
            b'\\' => i += 2,
            b'(' => {
                depth += 1;
                i += 1;
            }
            b')' => {
                depth -= 1;
                i += 1;
            }
            _ => i += 1,
        }
    }
    i.min(bytes.len())
}

fn collect_array_strings(arr: &str, corpus: &mut Vec<String>) {
    let bytes = arr.as_bytes();
    let mut i = 1usize;
    while i < bytes.len() {
        if bytes[i] == b'(' {
            let end = read_balanced_literal_end(bytes, i);
            corpus.push(decode_pdf_metadata_string(&latin1_to_string(
                &bytes[i..end],
            )));
            i = end;
        } else if bytes[i] == b'<' && bytes.get(i + 1) != Some(&b'<') {
            let Some(rel) = bytes[i + 1..].iter().position(|&b| b == b'>') else {
                break;
            };
            let _ = push_hex_candidates(&latin1_to_string(&bytes[i + 1..i + 1 + rel]), corpus);
            i += 2 + rel;
        } else {
            i += 1;
        }
    }
}

pub(crate) fn collect_dictionary_strings(dict: &str, corpus: &mut Vec<String>) {
    for span in scan_dict_spans(dict) {
        let val = dict_value_slice(dict, &span);
        let t = val.trim();
        if t.starts_with('(') && t.ends_with(')') {
            corpus.push(decode_pdf_metadata_string(t));
        } else if t.starts_with("<<") && t.ends_with(">>") {
            collect_dictionary_strings(t, corpus);
        } else if t.starts_with('<') && t.ends_with('>') {
            let _ = push_hex_candidates(&t[1..t.len() - 1], corpus);
        } else if t.starts_with('[') {
            collect_array_strings(t, corpus);
        }
    }
}

struct OpScanState {
    active_font: Option<u32>,
    font_stack: Vec<Option<u32>>,
    last_name: String,
}

fn map_hex_with_font(
    hb: &[u8],
    active_font: Option<u32>,
    registry: &FontRegistry,
    reasons: &mut Vec<String>,
) -> Option<String> {
    active_font
        .and_then(|fid| {
            if let Some(cm) = registry.cmaps_by_obj.get(&fid) {
                decode_with_cmap(hb, cm)
            } else if registry.unmapped_cid_objs.contains(&fid) {
                reasons.push(format!(
                    "Glyph-encoded text uses font object {fid} without a /ToUnicode map."
                ));
                None
            } else {
                None
            }
        })
        .or_else(|| {
            registry
                .all_cmaps
                .iter()
                .find_map(|cm| decode_with_cmap(hb, cm))
        })
}

fn walk_stream_tokens(
    tokens: &[StreamToken],
    font_map: &BTreeMap<String, u32>,
    registry: &FontRegistry,
    st: &mut OpScanState,
    corpus: &mut Vec<String>,
    reasons: &mut Vec<String>,
) {
    for tok in tokens {
        match tok {
            StreamToken::Literal { raw, .. } => {
                corpus.push(decode_pdf_metadata_string(raw));
            }
            StreamToken::Hex { raw, .. } => {
                let inner = raw.trim_start_matches('<').trim_end_matches('>');
                if let Some(hb) = push_hex_candidates(inner, corpus)
                    && let Some(m) = map_hex_with_font(&hb, st.active_font, registry, reasons)
                {
                    corpus.push(m);
                }
            }
            StreamToken::Array { items, .. } => {
                let (mut arr_plain, mut arr_mapped) = (String::new(), String::new());
                for item in items {
                    match item {
                        StreamToken::Literal { raw, .. } => {
                            let dec = decode_pdf_metadata_string(raw);
                            arr_plain.push_str(&dec);
                            corpus.push(dec);
                        }
                        StreamToken::Hex { raw, .. } => {
                            let inner = raw.trim_start_matches('<').trim_end_matches('>');
                            if let Some(hb) = push_hex_candidates(inner, corpus)
                                && let Some(m) =
                                    map_hex_with_font(&hb, st.active_font, registry, reasons)
                            {
                                arr_mapped.push_str(&m);
                                corpus.push(m);
                            }
                            arr_plain.push_str(&decode_pdf_metadata_string(raw));
                        }
                        _ => {}
                    }
                }
                if !arr_plain.is_empty() {
                    corpus.push(arr_plain);
                }
                if !arr_mapped.is_empty() {
                    corpus.push(arr_mapped);
                }
            }
            StreamToken::Name { raw } => {
                st.last_name.clone_from(raw);
            }
            StreamToken::Op { raw } => match raw.as_str() {
                "Tf" => st.active_font = font_map.get(&st.last_name).copied(),
                "q" => st.font_stack.push(st.active_font),
                "Q" => {
                    if let Some(prev) = st.font_stack.pop() {
                        st.active_font = prev;
                    }
                }
                _ => {}
            },
            StreamToken::Dict { raw } => collect_dictionary_strings(raw, corpus),
            StreamToken::Number { .. } | StreamToken::InlineImage { .. } => {}
        }
    }
}

pub(crate) fn extract_strings_and_ops(
    text: &str,
    font_map: &BTreeMap<String, u32>,
    registry: &FontRegistry,
    corpus: &mut Vec<String>,
    reasons: &mut Vec<String>,
) {
    let mut st = OpScanState {
        active_font: None,
        font_stack: Vec::new(),
        last_name: String::new(),
    };
    if let Some(tokens) = tokenize_content_stream(&string_to_latin1(text)) {
        walk_stream_tokens(&tokens, font_map, registry, &mut st, corpus, reasons);
        return;
    }
    // Fail-safe linear fallback only if a content stream is truncated/unparseable.
    let bytes = text.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b'%' => {
                while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
                    i += 1;
                }
            }
            b'(' => {
                let end = read_balanced_literal_end(bytes, i);
                corpus.push(decode_pdf_metadata_string(&latin1_to_string(
                    &bytes[i..end],
                )));
                i = end;
            }
            b'<' if bytes.get(i + 1) != Some(&b'<') => {
                let Some(rel) = bytes[i + 1..].iter().position(|&b| b == b'>') else {
                    break;
                };
                let inner = latin1_to_string(&bytes[i + 1..i + 1 + rel]);
                if let Some(hb) = push_hex_candidates(&inner, corpus)
                    && let Some(m) = map_hex_with_font(&hb, st.active_font, registry, reasons)
                {
                    corpus.push(m);
                }
                i += 2 + rel;
            }
            _ => i += 1,
        }
    }
}
