//! Content-stream string/operator and dictionary string extraction for redaction verification.

use std::collections::BTreeMap;

use crate::pdf_type3_redact::pdf_parse::latin1_to_string;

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
    in_array: bool,
    arr_plain: String,
    arr_mapped: String,
}

fn handle_hex_operand(
    inner: &str,
    st: &mut OpScanState,
    registry: &FontRegistry,
    corpus: &mut Vec<String>,
    reasons: &mut Vec<String>,
) {
    let Some(hb) = push_hex_candidates(inner, corpus) else {
        return;
    };
    let mapped = st
        .active_font
        .and_then(|fid| {
            if let Some(cm) = registry.cmaps_by_obj.get(&fid) {
                decode_with_cmap(&hb, cm)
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
                .find_map(|cm| decode_with_cmap(&hb, cm))
        });
    if let Some(m) = mapped {
        if st.in_array {
            st.arr_mapped.push_str(&m);
        }
        corpus.push(m);
    }
    if st.in_array {
        st.arr_plain
            .push_str(&decode_pdf_metadata_string(&format!("<{inner}>")));
    }
}

pub(crate) fn extract_strings_and_ops(
    text: &str,
    font_map: &BTreeMap<String, u32>,
    registry: &FontRegistry,
    corpus: &mut Vec<String>,
    reasons: &mut Vec<String>,
) {
    let bytes = text.as_bytes();
    let mut last_name = String::new();
    let mut st = OpScanState {
        active_font: None,
        in_array: false,
        arr_plain: String::new(),
        arr_mapped: String::new(),
    };
    let mut i = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b'(' => {
                let end = read_balanced_literal_end(bytes, i);
                let dec = decode_pdf_metadata_string(&latin1_to_string(&bytes[i..end]));
                if st.in_array {
                    st.arr_plain.push_str(&dec);
                }
                corpus.push(dec);
                i = end;
            }
            b'<' if bytes.get(i + 1) != Some(&b'<') => {
                let Some(rel) = bytes[i + 1..].iter().position(|&b| b == b'>') else {
                    break;
                };
                let inner = latin1_to_string(&bytes[i + 1..i + 1 + rel]);
                handle_hex_operand(&inner, &mut st, registry, corpus, reasons);
                i += 2 + rel;
            }
            b'[' => {
                st.in_array = true;
                st.arr_plain.clear();
                st.arr_mapped.clear();
                i += 1;
            }
            b']' => {
                if !st.arr_plain.is_empty() {
                    corpus.push(std::mem::take(&mut st.arr_plain));
                }
                if !st.arr_mapped.is_empty() {
                    corpus.push(std::mem::take(&mut st.arr_mapped));
                }
                st.in_array = false;
                i += 1;
            }
            b'/' => {
                let s = i;
                i += 1;
                while i < bytes.len()
                    && !matches!(
                        bytes[i],
                        0 | 9
                            | 10
                            | 12
                            | 13
                            | 32
                            | b'('
                            | b')'
                            | b'<'
                            | b'>'
                            | b'['
                            | b']'
                            | b'{'
                            | b'}'
                            | b'/'
                            | b'%'
                    )
                {
                    i += 1;
                }
                last_name = latin1_to_string(&bytes[s..i]);
            }
            b'T' if bytes.get(i + 1) == Some(&b'f') => {
                st.active_font = font_map.get(&last_name).copied();
                i += 2;
            }
            _ => i += 1,
        }
    }
}
