//! Streaming parser for `xl/sharedStrings.xml` (plain text + rich-text runs + caps) (#3872).

use std::collections::{HashMap, HashSet};

use crate::xlsx::colors::resolve_color_attrs;
use crate::xlsx::styles::parse_underline_attr;
use crate::xlsx::types::{XlsxParseError, XlsxTextRun};
use crate::xlsx_stream::XLSX_MAX_SHARED_STRINGS;
use crate::xml_stream::{
    XmlStreamTokenizer, XmlToken, decode_entities_bounded, find_attr, local_name,
};

pub const XLSX_MAX_SHARED_STRINGS_CHARS: usize = 10_000_000;

#[derive(Debug, Default)]
pub struct ParsedSharedStrings {
    pub strings: Vec<String>,
    pub runs: HashMap<usize, Vec<XlsxTextRun>>,
}

/// Decodes OOXML `_xHHHH_` escape sequences and normalizes CRLF/CR to LF.
#[must_use]
pub fn unescape_ooxml_hex(text: &str) -> String {
    if !text.contains("_x") && !text.contains('\r') {
        return text.to_string();
    }
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if i + 7 <= bytes.len()
            && bytes[i] == b'_'
            && bytes[i + 1] == b'x'
            && bytes[i + 6] == b'_'
            && bytes[i + 2..i + 6].iter().all(u8::is_ascii_hexdigit)
            && let Ok(code) = u32::from_str_radix(&text[i + 2..i + 6], 16)
            && let Some(ch) = char::from_u32(code)
        {
            if ch == '\r' {
                out.push('\n');
                if text[i + 7..].starts_with("_x000A_") || text[i + 7..].starts_with("_x000a_") {
                    i += 14;
                    continue;
                }
                if bytes.get(i + 7) == Some(&b'\n') {
                    i += 8;
                    continue;
                }
            } else {
                out.push(ch);
            }
            i += 7;
            continue;
        }
        if bytes[i] == b'\r' {
            out.push('\n');
            i += if bytes.get(i + 1) == Some(&b'\n') {
                2
            } else {
                1
            };
            continue;
        }
        let ch = text[i..].chars().next().unwrap_or('\0');
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn is_run_styled(run: &XlsxTextRun) -> bool {
    run.bold.is_some()
        || run.italic.is_some()
        || run.underline.is_some()
        || run.strike.is_some()
        || run.color.is_some()
        || run.font_size.is_some()
        || run.font_name.is_some()
        || run.vert_align.is_some()
}

pub(crate) fn apply_run_prop(
    run: &mut XlsxTextRun,
    ln: &str,
    attrs: &str,
    theme_slots: &[String],
    indexed_colors: &[String],
    entity_budget: &mut usize,
) {
    let enabled = !matches!(
        find_attr(attrs, "val")
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("0" | "false" | "none")
    );
    match ln {
        "b" if enabled => run.bold = Some(true),
        "i" if enabled => run.italic = Some(true),
        "u" => run.underline = parse_underline_attr(attrs),
        "strike" if enabled => run.strike = Some(true),
        "sz" => {
            if let Some(v) = find_attr(attrs, "val").and_then(|s| s.parse::<f64>().ok())
                && v.is_finite()
                && v > 0.0
            {
                run.font_size = Some(v);
            }
        }
        "color" => run.color = resolve_color_attrs(attrs, theme_slots, indexed_colors),
        "rFont" => {
            if let Some(v) = find_attr(attrs, "val") {
                run.font_name = Some(
                    decode_entities_bounded(v, entity_budget).unwrap_or_else(|_| v.to_string()),
                );
            }
        }
        "vertAlign" => {
            if let Some(v) = find_attr(attrs, "val") {
                let lc = v.to_ascii_lowercase();
                if lc == "superscript" || lc == "subscript" {
                    run.vert_align = Some(lc);
                }
            }
        }
        _ => {}
    }
}

fn commit_si(
    current_si: &str,
    current_runs: &mut Vec<XlsxTextRun>,
    strings: &mut Vec<String>,
    runs_map: &mut HashMap<usize, Vec<XlsxTextRun>>,
    unique_pool: &mut HashSet<String>,
    unique_chars: &mut usize,
    max_shared_chars: usize,
) -> Result<(), XlsxParseError> {
    let idx = strings.len();
    let text = unescape_ooxml_hex(current_si);
    if !unique_pool.contains(&text) {
        *unique_chars += text.encode_utf16().count();
        if *unique_chars > max_shared_chars {
            return Err(XlsxParseError::document_open_failed(format!(
                "XLSX shared strings total character count exceeds limit ({max_shared_chars})."
            )));
        }
        unique_pool.insert(text.clone());
    }
    strings.push(text);
    if current_runs.iter().any(is_run_styled) {
        runs_map.insert(idx, std::mem::take(current_runs));
    } else {
        current_runs.clear();
    }
    Ok(())
}

#[allow(clippy::struct_excessive_bools)]
struct SharedStrState<'a> {
    theme_slots: &'a [String],
    indexed_colors: &'a [String],
    max_shared_chars: usize,
    strings: Vec<String>,
    runs_map: HashMap<usize, Vec<XlsxTextRun>>,
    unique_pool: HashSet<String>,
    unique_chars: usize,
    entity_budget: usize,
    in_si: bool,
    in_r: bool,
    in_rpr: bool,
    in_t: bool,
    rph_depth: usize,
    current_si: String,
    current_runs: Vec<XlsxTextRun>,
    current_run: Option<XlsxTextRun>,
}

impl SharedStrState<'_> {
    fn handle_start(&mut self, ln: &str, attrs: &str, self_closing: bool) {
        match ln {
            "si" if self.strings.len() < XLSX_MAX_SHARED_STRINGS => {
                if self_closing {
                    self.strings.push(String::new());
                } else {
                    self.in_si = true;
                    self.current_si.clear();
                    self.current_runs.clear();
                }
            }
            "rPh" if self.in_si && !self_closing => self.rph_depth += 1,
            "r" if self.in_si && self.rph_depth == 0 && !self_closing => {
                self.in_r = true;
                self.current_run = Some(XlsxTextRun::default());
            }
            "rPr" if self.in_r && !self_closing => self.in_rpr = true,
            "t" if self.in_si && self.rph_depth == 0 && !self_closing => self.in_t = true,
            _ if self.in_rpr => {
                if let Some(run) = self.current_run.as_mut() {
                    apply_run_prop(
                        run,
                        ln,
                        attrs,
                        self.theme_slots,
                        self.indexed_colors,
                        &mut self.entity_budget,
                    );
                }
            }
            _ => {}
        }
    }

    fn handle_end(&mut self, ln: &str) -> Result<(), XlsxParseError> {
        match ln {
            "si" if self.in_si => {
                commit_si(
                    &self.current_si,
                    &mut self.current_runs,
                    &mut self.strings,
                    &mut self.runs_map,
                    &mut self.unique_pool,
                    &mut self.unique_chars,
                    self.max_shared_chars,
                )?;
                self.in_si = false;
                self.in_r = false;
                self.in_rpr = false;
                self.in_t = false;
                self.rph_depth = 0;
            }
            "rPh" if self.rph_depth > 0 => self.rph_depth -= 1,
            "rPr" => self.in_rpr = false,
            "r" if self.in_r => {
                self.in_r = false;
                self.in_rpr = false;
                if let Some(mut run) = self.current_run.take() {
                    run.text = unescape_ooxml_hex(&run.text);
                    if !run.text.is_empty() {
                        self.current_runs.push(run);
                    }
                }
            }
            "t" => self.in_t = false,
            _ => {}
        }
        Ok(())
    }
}

pub fn parse_shared_strings_full(
    xml: &str,
    theme_slots: &[String],
    indexed_colors: &[String],
    max_shared_chars: usize,
) -> Result<ParsedSharedStrings, XlsxParseError> {
    let mut tok = XmlStreamTokenizer::new(xml)
        .map_err(|e| XlsxParseError::document_open_failed(e.to_string()))?;
    let mut st = SharedStrState {
        theme_slots,
        indexed_colors,
        max_shared_chars,
        strings: Vec::new(),
        runs_map: HashMap::new(),
        unique_pool: HashSet::new(),
        unique_chars: 0,
        entity_budget: 0,
        in_si: false,
        in_r: false,
        in_rpr: false,
        in_t: false,
        rph_depth: 0,
        current_si: String::new(),
        current_runs: Vec::new(),
        current_run: None,
    };

    while let Some(token) = tok
        .next_token()
        .map_err(|e| XlsxParseError::document_open_failed(e.to_string()))?
    {
        match token {
            XmlToken::StartElement {
                name,
                attrs_raw: attrs,
                self_closing,
            } => st.handle_start(local_name(name), attrs, self_closing),
            XmlToken::EndElement { name } => st.handle_end(local_name(name))?,
            XmlToken::Text(t) if st.in_si && st.in_t && st.rph_depth == 0 => {
                let decoded = decode_entities_bounded(t, &mut st.entity_budget)
                    .map_err(|e| XlsxParseError::document_open_failed(e.to_string()))?;
                st.current_si.push_str(&decoded);
                if let Some(run) = st.current_run.as_mut() {
                    run.text.push_str(&decoded);
                }
            }
            XmlToken::CData(t) if st.in_si && st.in_t && st.rph_depth == 0 => {
                st.current_si.push_str(t);
                if let Some(run) = st.current_run.as_mut() {
                    run.text.push_str(t);
                }
            }
            _ => {}
        }
    }

    Ok(ParsedSharedStrings {
        strings: st.strings,
        runs: st.runs_map,
    })
}
