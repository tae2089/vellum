use serde::{Deserialize, Serialize};

#[path = "compliance_fonts.rs"]
mod compliance_fonts;
#[path = "compliance_stream.rs"]
mod compliance_stream;
#[path = "compliance_tags.rs"]
mod compliance_tags;

use compliance_stream::{extract_dict_and_xmp_bytes, find_subslice};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ComplianceProfile {
    PdfA,
    PdfUa,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ComplianceSeverity {
    Error,
    Warning,
    Info,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComplianceIssue {
    pub profile: ComplianceProfile,
    pub severity: ComplianceSeverity,
    pub code: String,
    pub message: String,
}

/// Use struct update syntax with `..PdfComplianceReport::default()` to leave
/// optional fields and collections empty when constructing reports.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(clippy::struct_excessive_bools)]
pub struct PdfComplianceReport {
    pub is_pdfa_compliant: bool,
    pub is_pdfua_compliant: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pdfa_part: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pdfa_conformance: Option<String>,
    pub has_xmp_metadata: bool,
    pub has_output_intents: bool,
    pub font_descriptor_count: usize,
    pub embedded_font_count: usize,
    pub has_struct_tree_root: bool,
    pub is_marked: bool,
    pub has_document_lang: bool,
    pub figure_count: usize,
    pub figure_missing_alt_count: usize,
    pub issues: Vec<ComplianceIssue>,
    /// Checks for which the scanner could not obtain complete evidence.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unavailable_checks: Vec<String>,
}

fn count_token(haystack: &[u8], needle: &[u8]) -> usize {
    let mut count = 0;
    let mut from = 0;
    while let Some(pos) = find_subslice(haystack, needle, from) {
        count += 1;
        from = pos + needle.len();
    }
    count
}

fn extract_xml_tag_or_attr(text: &str, name: &str) -> Option<String> {
    let attr_pattern = format!("{name}=\"");
    if let Some(idx) = text.find(&attr_pattern) {
        let rest = &text[idx + attr_pattern.len()..];
        if let Some(end) = rest.find('"') {
            let value = rest[..end].trim();
            if !value.is_empty() {
                return Some(value.to_string());
            }
        }
    }
    let open_tag = format!("<{name}>");
    let close_tag = format!("</{name}>");
    if let Some(start) = text.find(&open_tag) {
        let rest = &text[start + open_tag.len()..];
        if let Some(end) = rest.find(&close_tag) {
            let value = rest[..end].trim();
            if !value.is_empty() {
                return Some(value.to_string());
            }
        }
    }
    None
}

fn is_token_boundary(byte: Option<u8>) -> bool {
    byte.is_none_or(|b| {
        b.is_ascii_whitespace() || matches!(b, b'/' | b'<' | b'>' | b'[' | b']' | b'(' | b')')
    })
}

fn contains_pdf_name(slice: &[u8], name: &[u8]) -> bool {
    let mut from = 0;
    while let Some(pos) = find_subslice(slice, name, from) {
        if is_token_boundary(slice.get(pos + name.len()).copied()) {
            return true;
        }
        from = pos + name.len();
    }
    false
}

fn check_pdfa_metadata(
    dict_bytes: &[u8],
    xml_bytes: &[u8],
    xml_lossy: &str,
    issues: &mut Vec<ComplianceIssue>,
) -> (bool, Option<String>, Option<String>, bool) {
    let has_xmp_metadata =
        count_token(xml_bytes, b"xmpmeta") > 0 || count_token(xml_bytes, b"xpacket") > 0;
    let pdfa_part = extract_xml_tag_or_attr(xml_lossy, "pdfaid:part");
    let pdfa_conformance = extract_xml_tag_or_attr(xml_lossy, "pdfaid:conformance");
    let has_output_intents = contains_pdf_name(dict_bytes, b"/OutputIntents");

    if !has_xmp_metadata {
        issues.push(ComplianceIssue {
            profile: ComplianceProfile::PdfA,
            severity: ComplianceSeverity::Error,
            code: "PDFA_MISSING_XMP".to_string(),
            message: "Document lacks XMP metadata stream (xmpmeta/xpacket)".to_string(),
        });
    }
    if pdfa_part.is_none() || pdfa_conformance.is_none() {
        issues.push(ComplianceIssue {
            profile: ComplianceProfile::PdfA,
            severity: ComplianceSeverity::Error,
            code: "PDFA_MISSING_ID".to_string(),
            message: "XMP metadata is missing pdfaid:part or pdfaid:conformance".to_string(),
        });
    }
    if !has_output_intents {
        issues.push(ComplianceIssue {
            profile: ComplianceProfile::PdfA,
            severity: ComplianceSeverity::Error,
            code: "PDFA_MISSING_OUTPUT_INTENTS".to_string(),
            message: "Document lacks /OutputIntents color profile dictionary".to_string(),
        });
    }
    (
        has_xmp_metadata,
        pdfa_part,
        pdfa_conformance,
        has_output_intents,
    )
}

fn resolve_mark_info_indirect(dict_bytes: &[u8]) -> bool {
    let mut from = 0usize;
    while let Some(pos) = find_subslice(dict_bytes, b"/MarkInfo", from) {
        let after = dict_bytes[pos + 9..].trim_ascii_start();
        let mut num_len = 0usize;
        while num_len < after.len() && after[num_len].is_ascii_digit() {
            num_len += 1;
        }
        if num_len > 0
            && let Ok(id_str) = std::str::from_utf8(&after[..num_len])
            && let Ok(obj_id) = id_str.parse::<u32>()
        {
            let rest = after[num_len..].trim_ascii_start();
            let mut gen_len = 0usize;
            while gen_len < rest.len() && rest[gen_len].is_ascii_digit() {
                gen_len += 1;
            }
            if gen_len > 0 && rest[gen_len..].trim_ascii_start().starts_with(b"R") {
                let needle = format!("{obj_id} ");
                let mut o = 0usize;
                while let Some(op) = find_subslice(dict_bytes, needle.as_bytes(), o) {
                    let tail = &dict_bytes[op + needle.len()..];
                    if let Some(obj_kw) = find_subslice(&tail[..tail.len().min(16)], b"obj", 0) {
                        let body = &tail[obj_kw + 3..];
                        let window = &body[..body.len().min(256)];
                        if find_subslice(window, b"/Marked", 0).is_some()
                            && find_subslice(window, b"true", 0).is_some()
                            && find_subslice(window, b"false", 0).is_none()
                        {
                            return true;
                        }
                    }
                    o = op + needle.len();
                }
            }
        }
        from = pos + 9;
    }
    false
}

fn check_pdfua_structure(
    pdf: &[u8],
    tags: compliance_tags::Tags,
    issues: &mut Vec<ComplianceIssue>,
) -> (bool, bool, bool, usize, usize) {
    let has_struct_tree_root = contains_pdf_name(pdf, b"/StructTreeRoot");
    let compliance_tags::Tags {
        is_marked: direct_marked,
        figure_count,
        figure_missing_alt_count,
    } = tags;
    let is_marked = direct_marked || resolve_mark_info_indirect(pdf);
    let has_document_lang = contains_pdf_name(pdf, b"/Lang");

    if !has_struct_tree_root {
        issues.push(ComplianceIssue {
            profile: ComplianceProfile::PdfUa,
            severity: ComplianceSeverity::Error,
            code: "PDFUA_MISSING_STRUCT_TREE".to_string(),
            message: "Document lacks /StructTreeRoot logical structure tree".to_string(),
        });
    }
    if !is_marked {
        issues.push(ComplianceIssue {
            profile: ComplianceProfile::PdfUa,
            severity: ComplianceSeverity::Error,
            code: "PDFUA_NOT_MARKED".to_string(),
            message: "Document /MarkInfo dictionary does not specify /Marked true".to_string(),
        });
    }
    if !has_document_lang {
        issues.push(ComplianceIssue {
            profile: ComplianceProfile::PdfUa,
            severity: ComplianceSeverity::Error,
            code: "PDFUA_MISSING_LANG".to_string(),
            message: "Document catalog lacks /Lang natural language specification".to_string(),
        });
    }
    if figure_missing_alt_count > 0 {
        issues.push(ComplianceIssue {
            profile: ComplianceProfile::PdfUa,
            severity: ComplianceSeverity::Error,
            code: "PDFUA_FIGURE_MISSING_ALT".to_string(),
            message: format!(
                "{figure_missing_alt_count} of {figure_count} /Figure tag(s) lack /Alt text"
            ),
        });
    }
    (
        has_struct_tree_root,
        is_marked,
        has_document_lang,
        figure_count,
        figure_missing_alt_count,
    )
}

#[must_use]
pub fn validate_pdf_compliance(pdf_bytes: &[u8]) -> PdfComplianceReport {
    let (dict_bytes, xmp_bytes) = extract_dict_and_xmp_bytes(pdf_bytes);
    let Some(tags) = compliance_tags::scan(&dict_bytes) else {
        return PdfComplianceReport {
            unavailable_checks: [
                "PDFA_XMP",
                "PDFA_ID",
                "PDFA_OUTPUT_INTENTS",
                "PDFA_FONT_EMBEDDING",
                "PDFUA_STRUCTURE",
                "PDFUA_MARKED",
                "PDFUA_LANGUAGE",
                "PDFUA_FIGURE_ALT",
            ]
            .into_iter()
            .map(String::from)
            .collect(),
            ..PdfComplianceReport::default()
        };
    };
    let mut issues = Vec::new();
    let xml_slice = if xmp_bytes.is_empty() {
        dict_bytes.as_slice()
    } else {
        xmp_bytes.as_slice()
    };
    let xml_lossy = String::from_utf8_lossy(xml_slice);

    let (has_xmp_metadata, pdfa_part, pdfa_conformance, has_output_intents) =
        check_pdfa_metadata(&dict_bytes, xml_slice, &xml_lossy, &mut issues);
    let (font_descriptor_count, embedded_font_count) =
        compliance_fonts::check_font_embedding(&dict_bytes, &mut issues);
    let (
        has_struct_tree_root,
        is_marked,
        has_document_lang,
        figure_count,
        figure_missing_alt_count,
    ) = check_pdfua_structure(&dict_bytes, tags, &mut issues);

    let archival_ok = !issues
        .iter()
        .any(|i| i.profile == ComplianceProfile::PdfA && i.severity == ComplianceSeverity::Error);
    let accessible_ok = !issues
        .iter()
        .any(|i| i.profile == ComplianceProfile::PdfUa && i.severity == ComplianceSeverity::Error);

    PdfComplianceReport {
        is_pdfa_compliant: archival_ok,
        is_pdfua_compliant: accessible_ok,
        pdfa_part,
        pdfa_conformance,
        has_xmp_metadata,
        has_output_intents,
        font_descriptor_count,
        embedded_font_count,
        has_struct_tree_root,
        is_marked,
        has_document_lang,
        figure_count,
        figure_missing_alt_count,
        issues,
        unavailable_checks: Vec::new(),
    }
}
