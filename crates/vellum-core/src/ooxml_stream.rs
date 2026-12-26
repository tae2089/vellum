//! Streaming byte-slice DOCX (`word/document.xml`) parser.

use serde::{Deserialize, Serialize};

use crate::xml_stream::{
    XmlStreamError, XmlStreamTokenizer, XmlToken, decode_entities_bounded, find_attr, local_name,
};

const MAX_BLOCKS: usize = 50_000;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(clippy::struct_excessive_bools)]
pub struct StreamRunStyle {
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font_size: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamRun {
    pub text: String,
    pub style: StreamRunStyle,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hyperlink_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DocxStreamBlock {
    Paragraph {
        runs: Vec<StreamRun>,
        heading_level: Option<u8>,
        align: String,
        image_refs: Vec<String>,
    },
    Table {
        rows: Vec<Vec<String>>,
    },
    PageBreak,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxStreamDocument {
    pub title: String,
    pub blocks: Vec<DocxStreamBlock>,
    pub truncated: bool,
}

fn parse_docx_heading(val: &str) -> Option<u8> {
    let lower = val.trim().to_ascii_lowercase();
    if lower == "title" {
        return Some(1);
    }
    if lower == "subtitle" {
        return Some(2);
    }
    lower
        .strip_prefix("heading")
        .and_then(|s| s.trim().parse::<u8>().ok())
        .map(|d| d.clamp(1, 6))
}

fn is_toggle_on(attrs_raw: &str) -> bool {
    !matches!(
        find_attr(attrs_raw, "val")
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("0" | "false" | "none")
    )
}

#[derive(Default, PartialEq, Eq)]
enum TextPos {
    #[default]
    Outside,
    InParagraph,
    InRun,
    InText,
}

#[derive(Default, PartialEq, Eq)]
enum TablePos {
    #[default]
    Outside,
    InRow,
    InCell,
}

#[derive(Default)]
struct DocxState {
    text_pos: TextPos,
    table_pos: TablePos,
    tbl_depth: usize,
    skip_depth: usize,
    omath_depth: usize,
    active_hyperlink: Option<String>,
    heading_level: Option<u8>,
    align: String,
    runs: Vec<StreamRun>,
    run_text: String,
    run_style: StreamRunStyle,
    image_refs: Vec<String>,
    table_rows: Vec<Vec<String>>,
    current_row: Vec<String>,
    cell_text: String,
    entity_budget: usize,
}

impl DocxState {
    fn in_run(&self) -> bool {
        matches!(self.text_pos, TextPos::InRun | TextPos::InText)
    }

    fn flush_run(&mut self) {
        if self.run_text.is_empty() {
            return;
        }
        if self.tbl_depth > 0 && self.table_pos == TablePos::InCell {
            self.cell_text.push_str(&self.run_text);
        } else {
            self.runs.push(StreamRun {
                text: std::mem::take(&mut self.run_text),
                style: self.run_style.clone(),
                hyperlink_id: self.active_hyperlink.clone(),
            });
        }
        self.run_text.clear();
    }

    fn flush_paragraph(&mut self, blocks: &mut Vec<DocxStreamBlock>, truncated: &mut bool) {
        self.flush_run();
        if (self.tbl_depth > 0 && self.table_pos == TablePos::InCell)
            || (self.runs.is_empty() && self.image_refs.is_empty())
        {
            return;
        }
        if blocks.len() >= MAX_BLOCKS {
            *truncated = true;
            self.runs.clear();
            self.image_refs.clear();
            return;
        }
        blocks.push(DocxStreamBlock::Paragraph {
            runs: std::mem::take(&mut self.runs),
            heading_level: self.heading_level.take(),
            align: if self.align.is_empty() {
                "left".to_string()
            } else {
                std::mem::take(&mut self.align)
            },
            image_refs: std::mem::take(&mut self.image_refs),
        });
    }

    fn on_start(
        &mut self,
        name: &str,
        attrs_raw: &str,
        self_closing: bool,
        blocks: &mut Vec<DocxStreamBlock>,
        truncated: &mut bool,
    ) {
        let ln = local_name(name);
        if self.skip_depth > 0 {
            if matches!(ln, "del" | "moveFrom") && !self_closing {
                self.skip_depth += 1;
            }
            return;
        }
        match ln {
            "del" | "moveFrom" if !self_closing => self.skip_depth = 1,
            "oMath" if !self_closing => {
                self.omath_depth += 1;
                if self.text_pos == TextPos::InParagraph {
                    self.run_style = StreamRunStyle {
                        italic: true,
                        ..StreamRunStyle::default()
                    };
                    self.text_pos = TextPos::InRun;
                }
            }
            "hyperlink" if self.text_pos != TextPos::Outside && !self_closing => {
                self.active_hyperlink = find_attr(attrs_raw, "id").map(str::to_string);
            }
            "br" if find_attr(attrs_raw, "type") == Some("page")
                && self.tbl_depth == 0
                && self.text_pos != TextPos::Outside =>
            {
                self.flush_paragraph(blocks, truncated);
                if blocks.len() < MAX_BLOCKS {
                    blocks.push(DocxStreamBlock::PageBreak);
                } else {
                    *truncated = true;
                }
            }
            "tbl" if !self_closing => {
                self.tbl_depth += 1;
                if self.tbl_depth == 1 {
                    self.table_rows.clear();
                }
            }
            "tr" if self.tbl_depth == 1 && !self_closing => {
                self.table_pos = TablePos::InRow;
                self.current_row.clear();
            }
            "tc" if self.tbl_depth == 1 && self.table_pos == TablePos::InRow && !self_closing => {
                self.table_pos = TablePos::InCell;
                self.cell_text.clear();
            }
            "p" if !self_closing => {
                self.text_pos = TextPos::InParagraph;
                self.heading_level = None;
                self.align.clear();
                self.runs.clear();
                self.image_refs.clear();
            }
            "pStyle" if self.text_pos != TextPos::Outside => {
                self.heading_level = find_attr(attrs_raw, "val").and_then(parse_docx_heading);
            }
            "jc" if self.text_pos != TextPos::Outside => {
                if let Some(v) = find_attr(attrs_raw, "val") {
                    self.align = match v {
                        "center" | "right" | "justify" => v.to_string(),
                        "both" => "justify".to_string(),
                        _ => "left".to_string(),
                    };
                }
            }
            "r" if self.text_pos != TextPos::Outside && !self_closing => {
                self.text_pos = TextPos::InRun;
                self.run_text.clear();
                self.run_style = StreamRunStyle {
                    italic: self.omath_depth > 0,
                    ..StreamRunStyle::default()
                };
            }
            "b" if self.in_run() => self.run_style.bold = is_toggle_on(attrs_raw),
            "i" if self.in_run() => self.run_style.italic = is_toggle_on(attrs_raw),
            "u" if self.in_run() => self.run_style.underline = is_toggle_on(attrs_raw),
            "strike" if self.in_run() => self.run_style.strike = is_toggle_on(attrs_raw),
            "sz" if self.in_run() => {
                self.run_style.font_size = find_attr(attrs_raw, "val")
                    .and_then(|v| v.parse::<f64>().ok())
                    .map(|hp| hp / 2.0);
            }
            "color" if self.in_run() => {
                if let Some(c) = find_attr(attrs_raw, "val").filter(|c| *c != "auto") {
                    self.run_style.color = Some(format!("#{c}"));
                }
            }
            "blip" => {
                if let Some(rid) = find_attr(attrs_raw, "embed") {
                    self.image_refs.push(rid.to_string());
                }
            }
            "t" if self.text_pos == TextPos::InRun && !self_closing => {
                self.text_pos = TextPos::InText;
            }
            _ => {}
        }
    }

    fn on_end(&mut self, name: &str, blocks: &mut Vec<DocxStreamBlock>, truncated: &mut bool) {
        let ln = local_name(name);
        if self.skip_depth > 0 {
            if matches!(ln, "del" | "moveFrom") {
                self.skip_depth -= 1;
            }
            return;
        }
        match ln {
            "oMath" if self.omath_depth > 0 => {
                self.flush_run();
                self.omath_depth -= 1;
                if self.omath_depth == 0 && self.text_pos != TextPos::Outside {
                    self.text_pos = TextPos::InParagraph;
                }
            }
            "hyperlink" => self.active_hyperlink = None,
            "t" if self.text_pos == TextPos::InText => self.text_pos = TextPos::InRun,
            "r" if self.in_run() => {
                self.flush_run();
                self.text_pos = TextPos::InParagraph;
            }
            "p" if self.text_pos != TextPos::Outside => {
                self.flush_paragraph(blocks, truncated);
                self.text_pos = TextPos::Outside;
            }
            "tc" if self.tbl_depth == 1 && self.table_pos == TablePos::InCell => {
                self.current_row.push(self.cell_text.trim().to_string());
                self.cell_text.clear();
                self.table_pos = TablePos::InRow;
            }
            "tr" if self.tbl_depth == 1 && self.table_pos != TablePos::Outside => {
                self.table_rows.push(std::mem::take(&mut self.current_row));
                self.table_pos = TablePos::Outside;
            }
            "tbl" if self.tbl_depth > 0 => {
                if self.tbl_depth == 1 && !self.table_rows.is_empty() {
                    if blocks.len() < MAX_BLOCKS {
                        blocks.push(DocxStreamBlock::Table {
                            rows: std::mem::take(&mut self.table_rows),
                        });
                    } else {
                        *truncated = true;
                        self.table_rows.clear();
                    }
                }
                self.tbl_depth -= 1;
            }
            _ => {}
        }
    }
}

/// Streams DOCX `word/document.xml` into paragraphs (with formatting/image refs) and tables.
pub fn parse_docx_stream_xml(title: &str, xml: &str) -> Result<DocxStreamDocument, XmlStreamError> {
    let mut tok = XmlStreamTokenizer::new(xml)?;
    let mut blocks = Vec::new();
    let mut truncated = false;
    let mut st = DocxState::default();
    while let Some(token) = tok.next_token()? {
        match token {
            XmlToken::StartElement {
                name,
                attrs_raw,
                self_closing,
            } => st.on_start(name, attrs_raw, self_closing, &mut blocks, &mut truncated),
            XmlToken::EndElement { name } => st.on_end(name, &mut blocks, &mut truncated),
            XmlToken::Text(t) if st.skip_depth == 0 && st.text_pos == TextPos::InText => {
                st.run_text
                    .push_str(&decode_entities_bounded(t, &mut st.entity_budget)?);
            }
            XmlToken::CData(t) if st.skip_depth == 0 && st.text_pos == TextPos::InText => {
                st.run_text.push_str(t);
            }
            XmlToken::Text(_) | XmlToken::CData(_) => {}
        }
    }
    Ok(DocxStreamDocument {
        title: title.to_string(),
        blocks,
        truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_docx_stream_formatting_tables_and_images() {
        let xml = r#"<w:document><w:body>
          <w:p><w:pPr><w:pStyle w:val="Heading1"/><w:jc w:val="center"/></w:pPr>
            <w:r><w:rPr><w:b/><w:sz w:val="32"/><w:color w:val="1E293B"/></w:rPr><w:t>제목 한글</w:t></w:r>
            <w:r><w:drawing><a:blip r:embed="rId5"/></w:drawing></w:r>
          </w:p>
          <w:tbl><w:tr><w:tc><w:p><w:r><w:t>셀A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>셀B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
        </w:body></w:document>"#;
        let doc = parse_docx_stream_xml("sample.docx", xml).expect("docx");
        assert_eq!(doc.blocks.len(), 2);
        match &doc.blocks[0] {
            DocxStreamBlock::Paragraph {
                runs,
                heading_level,
                align,
                image_refs,
            } => {
                assert_eq!(*heading_level, Some(1));
                assert_eq!(align, "center");
                assert_eq!(runs[0].text, "제목 한글");
                assert!(runs[0].style.bold);
                assert_eq!(runs[0].style.font_size, Some(16.0));
                assert_eq!(runs[0].style.color.as_deref(), Some("#1E293B"));
                assert_eq!(image_refs, &vec!["rId5".to_string()]);
            }
            DocxStreamBlock::Table { .. } | DocxStreamBlock::PageBreak => {
                panic!("expected paragraph")
            }
        }
        assert_eq!(
            doc.blocks[1],
            DocxStreamBlock::Table {
                rows: vec![vec!["셀A".to_string(), "셀B".to_string()]]
            }
        );
    }
}
