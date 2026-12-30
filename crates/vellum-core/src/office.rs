use serde::{Deserialize, Serialize};

use crate::xml_entities::{InvalidXmlCharPolicy, decode_xml_entities};
use crate::xml_stream::{XmlStreamTokenizer, XmlToken, find_attr, local_name};

const PAGE_BODY_HEIGHT_PT: u32 = 672;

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

#[derive(Debug)]
struct ParsedBlock {
    block: OfficeBlock,
    page_break_before: bool,
}

fn decode_xml_text(raw: &str) -> String {
    decode_xml_entities(raw, InvalidXmlCharPolicy::Strip)
}

fn parse_pstyle_level(attrs: &str) -> Option<u8> {
    let val = find_attr(attrs, "w:val")
        .or_else(|| find_attr(attrs, "val"))?
        .trim()
        .to_ascii_lowercase();
    if val == "title" {
        return Some(1);
    }
    if val == "subtitle" {
        return Some(2);
    }
    val.strip_prefix("heading")
        .and_then(|r| r.trim().parse::<u8>().ok())
        .map(|d| d.clamp(1, 6))
}

fn parse_outline_level(attrs: &str) -> Option<u8> {
    let raw = find_attr(attrs, "w:val")
        .or_else(|| find_attr(attrs, "val"))?
        .trim();
    let lvl = raw.parse::<u8>().ok()?;
    (lvl <= 5).then_some(lvl + 1)
}

fn visual_cols(text: &str) -> usize {
    text.chars()
        .map(|c| {
            let u = c as u32;
            let wide = (0x1100..=0x115F).contains(&u)
                || (0x2E80..=0xA4CF).contains(&u)
                || (0xAC00..=0xD7A3).contains(&u)
                || (0xF900..=0xFAFF).contains(&u)
                || (0xFE10..=0xFE6F).contains(&u)
                || (0xFF00..=0xFF60).contains(&u)
                || (0x20000..=0x2FFFD).contains(&u);
            if wide { 2 } else { 1 }
        })
        .sum()
}

fn estimate_block_height_pt(block: &OfficeBlock) -> u32 {
    match block {
        OfficeBlock::Heading { level, text } => {
            let lines = u32::try_from(visual_cols(text).div_ceil(48).max(1)).unwrap_or(1);
            lines.saturating_mul(if *level <= 2 { 28 } else { 24 })
        }
        OfficeBlock::Paragraph { text } => {
            let lines = u32::try_from(visual_cols(text).div_ceil(72).max(1)).unwrap_or(1);
            lines.saturating_mul(24)
        }
        OfficeBlock::TableRow { cells } => {
            let max_cols = cells.iter().map(|c| visual_cols(c)).max().unwrap_or(0);
            let lines = u32::try_from(max_cols.div_ceil(24).max(1)).unwrap_or(1);
            lines.saturating_mul(24)
        }
    }
}

fn paginate(items: &[ParsedBlock], body_height_pt: u32) -> Vec<OfficePage> {
    if items.is_empty() {
        return vec![OfficePage {
            page_index: 0,
            blocks: Vec::new(),
        }];
    }
    let mut pages = Vec::new();
    let mut cur = Vec::new();
    let mut used_h = 0u32;
    for item in items {
        let h = estimate_block_height_pt(&item.block);
        if !cur.is_empty() && (item.page_break_before || used_h.saturating_add(h) > body_height_pt)
        {
            pages.push(OfficePage {
                page_index: pages.len(),
                blocks: std::mem::take(&mut cur),
            });
            used_h = 0;
        }
        cur.push(item.block.clone());
        used_h = used_h.saturating_add(h);
    }
    if !cur.is_empty() {
        pages.push(OfficePage {
            page_index: pages.len(),
            blocks: cur,
        });
    }
    pages
}

#[derive(Default)]
struct StreamState {
    stack: Vec<&'static str>,
    blocks: Vec<ParsedBlock>,
    row_cells: Vec<String>,
    cell_text: String,
    para_text: String,
    heading_level: Option<u8>,
    pending_break: bool,
    para_break_before: bool,
    row_depth: u32,
    cell_depth: u32,
    para_depth: u32,
    text_depth: u32,
}

impl StreamState {
    fn flush_para(&mut self) {
        let txt = self.para_text.trim().to_string();
        self.para_text.clear();
        let level = self.heading_level.take();
        let break_before = std::mem::take(&mut self.para_break_before);
        if self.cell_depth > 0 {
            if !txt.is_empty() {
                if !self.cell_text.is_empty() {
                    self.cell_text.push(' ');
                }
                self.cell_text.push_str(&txt);
            }
            return;
        }
        if !txt.is_empty() {
            let block = level.map_or(OfficeBlock::Paragraph { text: txt.clone() }, |level| {
                OfficeBlock::Heading { level, text: txt }
            });
            self.blocks.push(ParsedBlock {
                block,
                page_break_before: break_before,
            });
        } else if break_before {
            self.pending_break = true;
        }
    }

    fn flush_row(&mut self) {
        if self.row_cells.iter().any(|c| !c.is_empty()) {
            self.blocks.push(ParsedBlock {
                block: OfficeBlock::TableRow {
                    cells: std::mem::take(&mut self.row_cells),
                },
                page_break_before: std::mem::take(&mut self.pending_break),
            });
        } else {
            self.row_cells.clear();
        }
    }

    fn on_start(&mut self, local: &str, attrs: &str, self_closing: bool, is_docx: bool) {
        match local {
            "tr" if self.row_depth == 0 => {
                self.row_depth = 1;
                self.row_cells.clear();
            }
            "tr" => self.row_depth = self.row_depth.saturating_add(1),
            "tc" if self.row_depth == 1 && self.cell_depth == 0 => {
                self.cell_depth = 1;
                self.cell_text.clear();
            }
            "tc" if self.cell_depth > 0 => self.cell_depth = self.cell_depth.saturating_add(1),
            "p" if self.para_depth == 0 => {
                self.para_depth = 1;
                self.para_text.clear();
                self.heading_level = if is_docx {
                    None
                } else {
                    find_attr(attrs, "styleIDRef")
                        .or_else(|| find_attr(attrs, "paraPrIDRef"))
                        .and_then(|v| {
                            let low = v.to_ascii_lowercase();
                            if low.contains("heading") || low.contains("개요") {
                                low.chars()
                                    .find(char::is_ascii_digit)
                                    .and_then(|c| c.to_digit(10))
                                    .and_then(|d| u8::try_from(d).ok())
                                    .filter(|&d| (1..=6).contains(&d))
                            } else {
                                None
                            }
                        })
                };
                self.para_break_before = std::mem::take(&mut self.pending_break);
            }
            "p" => self.para_depth = self.para_depth.saturating_add(1),
            "t" if self.para_depth > 0 => self.text_depth = self.text_depth.saturating_add(1),
            "pStyle" if is_docx && self.para_depth == 1 && self.heading_level.is_none() => {
                self.heading_level = parse_pstyle_level(attrs);
            }
            "outlineLvl" if is_docx && self.para_depth == 1 && self.heading_level.is_none() => {
                self.heading_level = parse_outline_level(attrs);
            }
            "pageBreakBefore" if is_docx && self.para_depth == 1 => {
                let val = find_attr(attrs, "w:val")
                    .or_else(|| find_attr(attrs, "val"))
                    .unwrap_or("1");
                if !matches!(val, "0" | "false" | "off") {
                    self.para_break_before = true;
                }
            }
            "br" if is_docx => {
                if find_attr(attrs, "w:type").or_else(|| find_attr(attrs, "type")) == Some("page") {
                    self.pending_break = true;
                }
            }
            "lastRenderedPageBreak" if is_docx => self.pending_break = true,
            "pageBreak" if !is_docx => self.pending_break = true,
            _ => {}
        }
        if self_closing {
            self.on_end(local, false);
        } else {
            self.stack.push(match local {
                "tr" => "tr",
                "tc" => "tc",
                "p" => "p",
                "t" => "t",
                _ => "",
            });
        }
    }

    fn on_end(&mut self, local: &str, pop_stack: bool) {
        let key = if pop_stack {
            let popped = self.stack.pop().unwrap_or(local);
            if popped.is_empty() { local } else { popped }
        } else {
            local
        };
        match key {
            "t" => self.text_depth = self.text_depth.saturating_sub(1),
            "p" if self.para_depth > 0 => {
                self.para_depth -= 1;
                if self.para_depth == 0 {
                    self.flush_para();
                }
            }
            "tc" if self.cell_depth > 0 => {
                self.cell_depth -= 1;
                if self.cell_depth == 0 {
                    self.row_cells.push(self.cell_text.trim().to_string());
                    self.cell_text.clear();
                }
            }
            "tr" if self.row_depth > 0 => {
                self.row_depth -= 1;
                if self.row_depth == 0 {
                    self.flush_row();
                }
            }
            _ => {}
        }
    }
}

fn parse_blocks_streaming(xml: &str, is_docx: bool) -> Vec<ParsedBlock> {
    let Ok(mut tok) = XmlStreamTokenizer::new(xml) else {
        return Vec::new();
    };
    let mut state = StreamState::default();
    while let Ok(Some(token)) = tok.next_token() {
        match token {
            XmlToken::StartElement {
                name,
                attrs_raw,
                self_closing,
            } => state.on_start(local_name(name), attrs_raw, self_closing, is_docx),
            XmlToken::EndElement { name } => state.on_end(local_name(name), true),
            XmlToken::Text(t) | XmlToken::CData(t) if state.text_depth > 0 => {
                state.para_text.push_str(&decode_xml_text(t));
            }
            XmlToken::Text(_) | XmlToken::CData(_) => {}
        }
    }
    state.blocks
}

fn docx_body_height_pt(xml: &str) -> u32 {
    let pg_sz = crate::xlsx::drawing_anchor::find_tag_blocks(xml, "pgSz")
        .into_iter()
        .next()
        .map(|b| crate::pptx::theme::split_block(b).0);
    let pg_mar = crate::xlsx::drawing_anchor::find_tag_blocks(xml, "pgMar")
        .into_iter()
        .next()
        .map(|b| crate::pptx::theme::split_block(b).0);
    let twips = |attrs: Option<&str>, key: &str| {
        attrs.and_then(|a| {
            find_attr(a, key)
                .or_else(|| find_attr(a, &format!("w:{key}")))
                .and_then(|v| v.parse::<u32>().ok())
        })
    };
    let Some(h) = twips(pg_sz, "h") else {
        return PAGE_BODY_HEIGHT_PT;
    };
    let top = twips(pg_mar, "top").unwrap_or(1440);
    let bottom = twips(pg_mar, "bottom").unwrap_or(1440);
    let body_pt = h.saturating_sub(top.saturating_add(bottom)) / 20;
    if body_pt >= 100 {
        body_pt
    } else {
        PAGE_BODY_HEIGHT_PT
    }
}

/// Parses HWPX section XML (`Contents/section*.xml`) into a normalized `OfficeDocumentIr`.
#[must_use]
pub fn parse_hwpx_xml(title: &str, xml: &str) -> OfficeDocumentIr {
    let blocks = parse_blocks_streaming(xml, false);
    OfficeDocumentIr {
        format: OfficeFormat::Hwpx,
        title: title.to_string(),
        pages: paginate(&blocks, PAGE_BODY_HEIGHT_PT),
    }
}

/// Parses DOCX document XML (`word/document.xml`) into a normalized `OfficeDocumentIr`.
#[must_use]
pub fn parse_docx_xml(title: &str, xml: &str) -> OfficeDocumentIr {
    let blocks = parse_blocks_streaming(xml, true);
    OfficeDocumentIr {
        format: OfficeFormat::Docx,
        title: title.to_string(),
        pages: paginate(&blocks, docx_body_height_pt(xml)),
    }
}
