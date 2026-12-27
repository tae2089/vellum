//! Streaming byte-slice DOCX (`word/document.xml`) parser.

pub use crate::ooxml_stream_types::{
    DocxStreamBlock, DocxStreamDocument, StreamRun, StreamRunStyle,
};
use crate::ooxml_stream_types::{
    TablePos, TextPos, empty_paragraph_block, is_toggle_on, parse_docx_heading, parse_emu_pt,
    parse_twips_pt,
};
use crate::xml_stream::{
    XmlStreamError, XmlStreamTokenizer, XmlToken, decode_entities_bounded, find_attr, local_name,
};

const MAX_BLOCKS: usize = 50_000;

#[derive(Default)]
struct DocxState {
    text_pos: TextPos,
    table_pos: TablePos,
    tbl_depth: usize,
    txbx_depth: usize,
    skip_depth: usize,
    omath_depth: usize,
    para_had_page_break: bool,
    active_hyperlink: Option<String>,
    heading_level: Option<u8>,
    align: String,
    indent_left: Option<f64>,
    first_line_indent: Option<f64>,
    space_before: Option<f64>,
    space_after: Option<f64>,
    runs: Vec<StreamRun>,
    run_text: String,
    run_style: StreamRunStyle,
    run_vanished: bool,
    image_refs: Vec<String>,
    image_sizes: Vec<(f64, f64)>,
    last_extent: Option<(f64, f64)>,
    table_rows: Vec<Vec<String>>,
    current_row: Vec<String>,
    cell_text: String,
    cell_para_sep_pending: bool,
    entity_budget: usize,
}

impl DocxState {
    fn in_run(&self) -> bool {
        matches!(self.text_pos, TextPos::InRun | TextPos::InText)
    }

    fn reset_para(&mut self) {
        self.para_had_page_break = false;
        self.heading_level = None;
        self.align.clear();
        self.indent_left = None;
        self.first_line_indent = None;
        self.space_before = None;
        self.space_after = None;
        self.runs.clear();
        self.image_refs.clear();
        self.image_sizes.clear();
        self.last_extent = None;
    }

    fn flush_run(&mut self) {
        if self.run_vanished {
            self.run_text.clear();
            return;
        }
        if self.run_text.is_empty() {
            return;
        }
        if self.tbl_depth > 0 && self.table_pos == TablePos::InCell {
            if self.cell_para_sep_pending && !self.cell_text.is_empty() {
                self.cell_text.push('\n');
            }
            self.cell_para_sep_pending = false;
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

    fn push_empty_para(blocks: &mut Vec<DocxStreamBlock>, truncated: &mut bool) {
        if blocks.len() >= MAX_BLOCKS {
            *truncated = true;
            return;
        }
        blocks.push(empty_paragraph_block());
    }

    fn flush_paragraph(
        &mut self,
        blocks: &mut Vec<DocxStreamBlock>,
        truncated: &mut bool,
        allow_empty: bool,
    ) {
        self.flush_run();
        if self.tbl_depth > 0 && self.table_pos == TablePos::InCell {
            return;
        }
        let is_empty = self.runs.is_empty() && self.image_refs.is_empty();
        if is_empty && (!allow_empty || self.para_had_page_break) {
            return;
        }
        if blocks.len() >= MAX_BLOCKS {
            *truncated = true;
            self.runs.clear();
            self.image_refs.clear();
            self.image_sizes.clear();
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
            image_sizes: std::mem::take(&mut self.image_sizes),
            indent_left: self.indent_left.take(),
            first_line_indent: self.first_line_indent.take(),
            space_before: self.space_before.take(),
            space_after: self.space_after.take(),
        });
    }

    fn apply_para_or_run_prop(&mut self, ln: &str, attrs_raw: &str) {
        match ln {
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
            "ind" if self.text_pos != TextPos::Outside => {
                self.indent_left = parse_twips_pt(attrs_raw, "left")
                    .or_else(|| parse_twips_pt(attrs_raw, "start"));
                self.first_line_indent = parse_twips_pt(attrs_raw, "firstLine")
                    .or_else(|| parse_twips_pt(attrs_raw, "hanging").map(|v| -v));
            }
            "spacing" if self.text_pos != TextPos::Outside => {
                if let Some(b) = parse_twips_pt(attrs_raw, "before") {
                    self.space_before = Some(b);
                }
                if let Some(a) = parse_twips_pt(attrs_raw, "after") {
                    self.space_after = Some(a);
                }
            }
            "b" if self.in_run() => self.run_style.bold = is_toggle_on(attrs_raw),
            "i" if self.in_run() => self.run_style.italic = is_toggle_on(attrs_raw),
            "u" if self.in_run() => self.run_style.underline = is_toggle_on(attrs_raw),
            "strike" if self.in_run() => self.run_style.strike = is_toggle_on(attrs_raw),
            "vanish" | "webHidden" if self.in_run() => self.run_vanished = is_toggle_on(attrs_raw),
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
            "extent" => {
                if let (Some(cx), Some(cy)) =
                    (parse_emu_pt(attrs_raw, "cx"), parse_emu_pt(attrs_raw, "cy"))
                {
                    self.last_extent = Some((cx, cy));
                }
            }
            "blip" => {
                if let Some(rid) = find_attr(attrs_raw, "embed") {
                    self.image_refs.push(rid.to_string());
                    self.image_sizes
                        .push(self.last_extent.unwrap_or((360.0, 220.0)));
                }
            }
            _ => {}
        }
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
        if matches!(ln, "txbxContent" | "textbox") {
            if !self_closing {
                self.txbx_depth += 1;
            }
            return;
        }
        if self.txbx_depth > 0 {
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
            "tab" if self.in_run() => self.run_text.push('\t'),
            "noBreakHyphen" if self.in_run() => self.run_text.push('-'),
            "br" if find_attr(attrs_raw, "type") == Some("page")
                && self.tbl_depth == 0
                && self.text_pos != TextPos::Outside =>
            {
                self.flush_paragraph(blocks, truncated, false);
                self.para_had_page_break = true;
                if blocks.len() < MAX_BLOCKS {
                    blocks.push(DocxStreamBlock::PageBreak);
                } else {
                    *truncated = true;
                }
            }
            "cr" | "br" if self.in_run() => self.run_text.push('\n'),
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
                self.cell_para_sep_pending = false;
            }
            "p" if self_closing && self.tbl_depth == 0 => Self::push_empty_para(blocks, truncated),
            "p" if !self_closing => {
                self.text_pos = TextPos::InParagraph;
                self.reset_para();
            }
            "r" if self.text_pos != TextPos::Outside && !self_closing => {
                self.text_pos = TextPos::InRun;
                self.run_text.clear();
                self.run_vanished = false;
                self.run_style = StreamRunStyle {
                    italic: self.omath_depth > 0,
                    ..StreamRunStyle::default()
                };
            }
            "t" if self.text_pos == TextPos::InRun && !self_closing => {
                self.text_pos = TextPos::InText;
            }
            _ => self.apply_para_or_run_prop(ln, attrs_raw),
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
        if matches!(ln, "txbxContent" | "textbox") && self.txbx_depth > 0 {
            self.txbx_depth -= 1;
            return;
        }
        if self.txbx_depth > 0 {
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
            "drawing" | "inline" | "anchor" => self.last_extent = None,
            "t" if self.text_pos == TextPos::InText => self.text_pos = TextPos::InRun,
            "r" if self.in_run() => {
                self.flush_run();
                self.text_pos = TextPos::InParagraph;
            }
            "p" if self.text_pos != TextPos::Outside => {
                self.flush_paragraph(blocks, truncated, true);
                if self.tbl_depth == 1
                    && self.table_pos == TablePos::InCell
                    && !self.cell_text.is_empty()
                {
                    self.cell_para_sep_pending = true;
                }
                self.text_pos = TextPos::Outside;
            }
            "tc" if self.tbl_depth == 1 && self.table_pos == TablePos::InCell => {
                self.current_row.push(self.cell_text.trim().to_string());
                self.cell_text.clear();
                self.cell_para_sep_pending = false;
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
            XmlToken::Text(t)
                if st.skip_depth == 0 && !st.run_vanished && st.text_pos == TextPos::InText =>
            {
                st.run_text
                    .push_str(&decode_entities_bounded(t, &mut st.entity_budget)?);
            }
            XmlToken::CData(t)
                if st.skip_depth == 0 && !st.run_vanished && st.text_pos == TextPos::InText =>
            {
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
