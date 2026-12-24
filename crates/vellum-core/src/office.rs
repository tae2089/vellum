use serde::{Deserialize, Serialize};

use crate::xfdf::unescape_xml;

const BLOCKS_PER_PAGE: usize = 28;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OfficeFormat {
    Hwpx,
    Docx,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum OfficeBlock {
    Heading { level: u8, text: String },
    Paragraph { text: String },
    TableRow { cells: Vec<String> },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficePage {
    pub page_index: usize,
    pub blocks: Vec<OfficeBlock>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficeDocumentIr {
    pub format: OfficeFormat,
    pub title: String,
    pub pages: Vec<OfficePage>,
}

fn decode_xml_text(raw: &str) -> String {
    let basic = unescape_xml(raw);
    if !basic.contains("&#") {
        return basic;
    }
    let mut out = String::with_capacity(basic.len());
    let mut rest = basic.as_str();
    while let Some(pos) = rest.find("&#") {
        out.push_str(&rest[..pos]);
        let after = &rest[pos + 2..];
        if let Some(semi) = after.find(';') {
            let body = &after[..semi];
            let parsed =
                if let Some(hex) = body.strip_prefix('x').or_else(|| body.strip_prefix('X')) {
                    u32::from_str_radix(hex, 16).ok()
                } else {
                    body.parse::<u32>().ok()
                };
            if let Some(ch) = parsed.and_then(char::from_u32) {
                out.push(ch);
                rest = &after[semi + 1..];
                continue;
            }
        }
        out.push_str("&#");
        rest = after;
    }
    out.push_str(rest);
    out
}

fn find_element_bounds<'a>(xml: &'a str, tag: &str) -> Option<(usize, &'a str, &'a str, usize)> {
    let open = format!("<{tag}");
    let mut search_from = 0;
    while let Some(rel) = xml[search_from..].find(&open) {
        let start = search_from + rel;
        let after_name = xml[start + open.len()..].chars().next()?;
        if !matches!(after_name, '>' | '/' | ' ' | '\t' | '\n' | '\r') {
            search_from = start + open.len();
            continue;
        }
        let gt_rel = xml[start..].find('>')?;
        let gt = start + gt_rel;
        let header = &xml[start + open.len()..gt];
        if header.trim_end().ends_with('/') {
            let end = gt + 1;
            return Some((start, header.trim_end_matches('/'), "", end));
        }
        let close = format!("</{tag}>");
        let close_rel = xml[gt + 1..].find(&close)?;
        let body_end = gt + 1 + close_rel;
        let end = body_end + close.len();
        return Some((start, header, &xml[gt + 1..body_end], end));
    }
    None
}

fn extract_all_text_tags(fragment: &str, text_tag: &str) -> String {
    let mut out = String::new();
    let mut rest = fragment;
    while let Some((_, _, body, end)) = find_element_bounds(rest, text_tag) {
        out.push_str(&decode_xml_text(body));
        rest = &rest[end..];
    }
    out.trim().to_string()
}

fn paginate(blocks: &[OfficeBlock]) -> Vec<OfficePage> {
    if blocks.is_empty() {
        return vec![OfficePage {
            page_index: 0,
            blocks: Vec::new(),
        }];
    }
    blocks
        .chunks(BLOCKS_PER_PAGE)
        .enumerate()
        .map(|(page_index, chunk)| OfficePage {
            page_index,
            blocks: chunk.to_vec(),
        })
        .collect()
}

fn detect_docx_heading_level(paragraph_xml: &str) -> Option<u8> {
    let (_, header, _, _) = find_element_bounds(paragraph_xml, "w:pStyle")?;
    let val_marker = "w:val=\"";
    let start = header.find(val_marker)? + val_marker.len();
    let end = header[start..].find('"')? + start;
    let val = header[start..end].to_ascii_lowercase();
    if val == "title" {
        return Some(1);
    }
    if val == "subtitle" {
        return Some(2);
    }
    if let Some(rest) = val.strip_prefix("heading") {
        let trimmed = rest.trim();
        let digit = trimmed.parse::<u8>().ok()?;
        return Some(digit.clamp(1, 6));
    }
    None
}

fn parse_docx_row(row_xml: &str) -> Option<OfficeBlock> {
    let mut cells = Vec::new();
    let mut rest = row_xml;
    while let Some((_, _, cell_xml, end)) = find_element_bounds(rest, "w:tc") {
        let mut cell_parts = Vec::new();
        let mut p_rest = cell_xml;
        while let Some((_, _, p_xml, p_end)) = find_element_bounds(p_rest, "w:p") {
            let txt = extract_all_text_tags(p_xml, "w:t");
            if !txt.is_empty() {
                cell_parts.push(txt);
            }
            p_rest = &p_rest[p_end..];
        }
        cells.push(cell_parts.join(" "));
        rest = &rest[end..];
    }
    if cells.iter().any(|c| !c.is_empty()) {
        Some(OfficeBlock::TableRow { cells })
    } else {
        None
    }
}

fn parse_hwpx_row(row_xml: &str) -> Option<OfficeBlock> {
    let mut cells = Vec::new();
    let mut rest = row_xml;
    while let Some((_, _, cell_xml, end)) = find_element_bounds(rest, "hp:tc") {
        let txt = extract_all_text_tags(cell_xml, "hp:t");
        cells.push(txt);
        rest = &rest[end..];
    }
    if cells.iter().any(|c| !c.is_empty()) {
        Some(OfficeBlock::TableRow { cells })
    } else {
        None
    }
}

fn parse_blocks_with_tables(
    xml: &str,
    tbl_tag: &str,
    row_tag: &str,
    p_tag: &str,
    t_tag: &str,
    is_docx: bool,
) -> Vec<OfficeBlock> {
    let mut blocks = Vec::new();
    let mut rest = xml;
    while !rest.is_empty() {
        let next_tbl = find_element_bounds(rest, tbl_tag);
        let next_p = find_element_bounds(rest, p_tag);
        match (next_tbl, next_p) {
            (Some((t_start, _, tbl_body, t_end)), Some((p_start, _, _, _)))
                if t_start < p_start =>
            {
                let mut r_rest = tbl_body;
                while let Some((_, _, row_body, r_end)) = find_element_bounds(r_rest, row_tag) {
                    let row = if is_docx {
                        parse_docx_row(row_body)
                    } else {
                        parse_hwpx_row(row_body)
                    };
                    if let Some(block) = row {
                        blocks.push(block);
                    }
                    r_rest = &r_rest[r_end..];
                }
                rest = &rest[t_end..];
            }
            (_, Some((_, _, p_body, p_end))) => {
                let text = extract_all_text_tags(p_body, t_tag);
                if !text.is_empty() {
                    if is_docx {
                        if let Some(level) = detect_docx_heading_level(p_body) {
                            blocks.push(OfficeBlock::Heading { level, text });
                        } else {
                            blocks.push(OfficeBlock::Paragraph { text });
                        }
                    } else {
                        blocks.push(OfficeBlock::Paragraph { text });
                    }
                }
                rest = &rest[p_end..];
            }
            (Some((_, _, tbl_body, t_end)), None) => {
                let mut r_rest = tbl_body;
                while let Some((_, _, row_body, r_end)) = find_element_bounds(r_rest, row_tag) {
                    let row = if is_docx {
                        parse_docx_row(row_body)
                    } else {
                        parse_hwpx_row(row_body)
                    };
                    if let Some(block) = row {
                        blocks.push(block);
                    }
                    r_rest = &r_rest[r_end..];
                }
                rest = &rest[t_end..];
            }
            (None, None) => break,
        }
    }
    blocks
}

/// Parses HWPX section XML (`Contents/section*.xml`) into a normalized `OfficeDocumentIr`.
#[must_use]
pub fn parse_hwpx_xml(title: &str, xml: &str) -> OfficeDocumentIr {
    let blocks = parse_blocks_with_tables(xml, "hp:tbl", "hp:tr", "hp:p", "hp:t", false);
    OfficeDocumentIr {
        format: OfficeFormat::Hwpx,
        title: title.to_string(),
        pages: paginate(&blocks),
    }
}

/// Parses DOCX document XML (`word/document.xml`) into a normalized `OfficeDocumentIr`.
#[must_use]
pub fn parse_docx_xml(title: &str, xml: &str) -> OfficeDocumentIr {
    let blocks = parse_blocks_with_tables(xml, "w:tbl", "w:tr", "w:p", "w:t", true);
    OfficeDocumentIr {
        format: OfficeFormat::Docx,
        title: title.to_string(),
        pages: paginate(&blocks),
    }
}

#[cfg(test)]
mod tests {
    use std::fmt::Write;

    use super::*;

    #[test]
    fn parses_korean_hwpx_paragraphs_tables_and_entities() {
        let xml = r#"
        <hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph">
          <hp:p><hp:run><hp:t>안녕하세요 &amp; Vellum &#x2605;</hp:t></hp:run></hp:p>
          <hp:tbl>
            <hp:tr>
              <hp:tc><hp:subList><hp:p><hp:run><hp:t>항목</hp:t></hp:run></hp:p></hp:subList></hp:tc>
              <hp:tc><hp:subList><hp:p><hp:run><hp:t>값</hp:t></hp:run></hp:p></hp:subList></hp:tc>
            </hp:tr>
            <hp:tr>
              <hp:tc><hp:subList><hp:p><hp:run><hp:t>문서</hp:t></hp:run></hp:p></hp:subList></hp:tc>
              <hp:tc><hp:subList><hp:p><hp:run><hp:t>한글 HWPX</hp:t></hp:run></hp:p></hp:subList></hp:tc>
            </hp:tr>
          </hp:tbl>
          <hp:p><hp:run><hp:t>마지막 단락</hp:t></hp:run></hp:p>
        </hs:sec>"#;

        let ir = parse_hwpx_xml("sample.hwpx", xml);
        assert_eq!(ir.format, OfficeFormat::Hwpx);
        assert_eq!(ir.pages.len(), 1);
        assert_eq!(ir.pages[0].blocks.len(), 4);
        assert_eq!(
            ir.pages[0].blocks[0],
            OfficeBlock::Paragraph {
                text: "안녕하세요 & Vellum ★".to_string(),
            }
        );
        assert_eq!(
            ir.pages[0].blocks[1],
            OfficeBlock::TableRow {
                cells: vec!["항목".to_string(), "값".to_string()],
            }
        );
        assert_eq!(
            ir.pages[0].blocks[3],
            OfficeBlock::Paragraph {
                text: "마지막 단락".to_string(),
            }
        );
    }

    #[test]
    fn parses_docx_headings_tables_and_paginates() {
        let mut xml = String::from(
            r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
              <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Vellum 사양서</w:t></w:r></w:p>
              <w:tbl><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"#,
        );
        for i in 0..30 {
            let _ = write!(xml, "<w:p><w:r><w:t>본문 {i}</w:t></w:r></w:p>");
        }
        xml.push_str("</w:body></w:document>");

        let ir = parse_docx_xml("spec.docx", &xml);
        assert_eq!(ir.format, OfficeFormat::Docx);
        assert_eq!(ir.pages.len(), 2);
        assert_eq!(
            ir.pages[0].blocks[0],
            OfficeBlock::Heading {
                level: 1,
                text: "Vellum 사양서".to_string(),
            }
        );
        assert_eq!(
            ir.pages[0].blocks[1],
            OfficeBlock::TableRow {
                cells: vec!["A".to_string(), "B".to_string()],
            }
        );
        assert_eq!(ir.pages[0].blocks.len(), BLOCKS_PER_PAGE);
        assert_eq!(ir.pages[1].blocks.len(), 4);
    }
}
