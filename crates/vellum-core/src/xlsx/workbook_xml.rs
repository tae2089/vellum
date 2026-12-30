//! Workbook XML (`xl/workbook.xml`) and workbook `.rels` parser (#3872, #3873).

use std::collections::HashMap;

use crate::xlsx::types::XlsxParseError;
use crate::xlsx::zip::normalize_zip_path;
use crate::xml_stream::{
    XmlStreamTokenizer, XmlToken, decode_entities_bounded, find_attr, local_name,
};

pub const XLSX_MAX_SHEETS: usize = 100;

#[derive(Debug)]
pub struct WorkbookSheetRef {
    pub name: String,
    pub r_id: String,
    pub hidden: bool,
}

#[derive(Debug)]
pub struct WorkbookMeta {
    pub date1904: bool,
    pub sheets: Vec<WorkbookSheetRef>,
    pub defined_names: HashMap<String, String>,
}

/// Uses the same locale-independent Unicode lowercase policy as the TS workbook resolver.
pub(super) fn defined_name_key(scope: &str, name: &str) -> String {
    format!("{scope}!{name}").to_lowercase()
}

pub fn parse_workbook_xml(xml: &str) -> Result<WorkbookMeta, XlsxParseError> {
    let mut tok = XmlStreamTokenizer::new(xml)
        .map_err(|e| XlsxParseError::document_open_failed(e.to_string()))?;
    let mut date1904 = false;
    let mut sheets = Vec::new();
    let mut raw_defined: Vec<(String, Option<usize>, String)> = Vec::new();
    let mut cur_dn: Option<(String, Option<usize>, String)> = None;
    let mut entity_budget = 0usize;

    while let Some(token) = tok
        .next_token()
        .map_err(|e| XlsxParseError::document_open_failed(e.to_string()))?
    {
        match token {
            XmlToken::StartElement {
                name,
                attrs_raw: attrs,
                self_closing,
            } => match local_name(name) {
                "workbookPr" => {
                    date1904 = matches!(
                        find_attr(attrs, "date1904")
                            .map(str::trim)
                            .map(str::to_ascii_lowercase)
                            .as_deref(),
                        Some("1" | "true")
                    );
                }
                "sheet" => {
                    let raw_name = find_attr(attrs, "name").unwrap_or("Sheet");
                    let decoded_name = decode_entities_bounded(raw_name, &mut entity_budget)
                        .unwrap_or_else(|_| raw_name.to_string());
                    let r_id = find_attr(attrs, "r:id")
                        .or_else(|| find_attr(attrs, "id"))
                        .unwrap_or("")
                        .to_string();
                    let state = find_attr(attrs, "state").map_or_default(str::to_ascii_lowercase);
                    sheets.push(WorkbookSheetRef {
                        name: decoded_name,
                        r_id,
                        hidden: state == "hidden" || state == "veryhidden",
                    });
                }
                "definedName" if !self_closing => {
                    if let Some(dn) = find_attr(attrs, "name") {
                        let local = find_attr(attrs, "localSheetId").and_then(|s| s.parse().ok());
                        cur_dn = Some((dn.to_string(), local, String::new()));
                    }
                }
                _ => {}
            },
            XmlToken::Text(t) => {
                if let Some((_, _, buf)) = cur_dn.as_mut() {
                    let dec = decode_entities_bounded(t, &mut entity_budget)
                        .unwrap_or_else(|_| t.to_string());
                    buf.push_str(&dec);
                }
            }
            XmlToken::CData(t) => {
                if let Some((_, _, buf)) = cur_dn.as_mut() {
                    buf.push_str(t);
                }
            }
            XmlToken::EndElement { name } if local_name(name) == "definedName" => {
                if let Some(dn) = cur_dn.take() {
                    raw_defined.push(dn);
                }
            }
            XmlToken::EndElement { .. } => {}
        }
    }
    if sheets.len() > XLSX_MAX_SHEETS {
        return Err(XlsxParseError::document_open_failed(format!(
            "XLSX workbook contains {} sheets (limit: {XLSX_MAX_SHEETS}).",
            sheets.len()
        )));
    }
    let mut defined_names = HashMap::new();
    for (name, local, val) in raw_defined {
        let scope = match local {
            None => "",
            Some(idx) => match sheets.get(idx) {
                Some(s) => s.name.as_str(),
                None => continue,
            },
        };
        defined_names.insert(defined_name_key(scope, &name), val.trim().to_string());
    }
    Ok(WorkbookMeta {
        date1904,
        sheets,
        defined_names,
    })
}

pub fn parse_workbook_rels(xml: &str) -> HashMap<String, String> {
    let mut rels = HashMap::new();
    let Ok(mut tok) = XmlStreamTokenizer::new(xml) else {
        return rels;
    };
    while let Ok(Some(token)) = tok.next_token() {
        if let XmlToken::StartElement {
            name,
            attrs_raw: attrs,
            ..
        } = token
            && local_name(name) == "Relationship"
            && let (Some(id), Some(target)) = (find_attr(attrs, "Id"), find_attr(attrs, "Target"))
        {
            rels.insert(id.to_string(), normalize_zip_path("xl", target));
        }
    }
    rels
}
