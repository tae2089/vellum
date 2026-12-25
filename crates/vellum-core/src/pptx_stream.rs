//! Streaming byte-slice PPTX (`ppt/slides/slide*.xml`) parser.

use serde::{Deserialize, Serialize};

use crate::xml_stream::{
    XmlStreamError, XmlStreamTokenizer, XmlToken, decode_entities_bounded, find_attr, local_name,
};

const EMU_PER_PT: f64 = 12_700.0;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxStreamTextBox {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub paragraphs: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxStreamTable {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub rows: Vec<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxStreamImage {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub embed_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxStreamSlide {
    pub slide_index: u32,
    pub text_boxes: Vec<PptxStreamTextBox>,
    pub tables: Vec<PptxStreamTable>,
    pub images: Vec<PptxStreamImage>,
}

fn emu_to_pt(raw: Option<&str>) -> f64 {
    raw.and_then(|s| s.parse::<f64>().ok())
        .map_or(0.0, |v| v / EMU_PER_PT)
}

#[derive(Default, PartialEq, Eq)]
enum ShapeKind {
    #[default]
    None,
    TextBox,
    Picture,
    GraphicFrame,
}

#[derive(Default, PartialEq, Eq)]
enum TableState {
    #[default]
    Outside,
    InTable,
    InRow,
    InCell,
}

#[derive(Default, PartialEq, Eq)]
enum TextState {
    #[default]
    Outside,
    InParagraph,
    InRunText,
}

#[derive(Default)]
struct PptxShapeBuf {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    paragraphs: Vec<String>,
    current_p: String,
    rows: Vec<Vec<String>>,
    current_row: Vec<String>,
    current_cell: String,
    embed_id: String,
}

#[derive(Default)]
struct PptxCursor {
    mode: ShapeKind,
    tbl: TableState,
    text: TextState,
    buf: PptxShapeBuf,
    text_boxes: Vec<PptxStreamTextBox>,
    tables: Vec<PptxStreamTable>,
    images: Vec<PptxStreamImage>,
    entity_budget: usize,
}

impl PptxCursor {
    fn on_start(&mut self, name: &str, attrs_raw: &str, self_closing: bool) {
        match local_name(name) {
            "sp" if !self_closing => {
                self.mode = ShapeKind::TextBox;
                self.buf = PptxShapeBuf::default();
            }
            "pic" if !self_closing => {
                self.mode = ShapeKind::Picture;
                self.buf = PptxShapeBuf::default();
            }
            "graphicFrame" if !self_closing => {
                self.mode = ShapeKind::GraphicFrame;
                self.buf = PptxShapeBuf::default();
            }
            "off" if self.mode != ShapeKind::None => {
                self.buf.x = emu_to_pt(find_attr(attrs_raw, "x"));
                self.buf.y = emu_to_pt(find_attr(attrs_raw, "y"));
            }
            "ext" if self.mode != ShapeKind::None => {
                self.buf.width = emu_to_pt(find_attr(attrs_raw, "cx"));
                self.buf.height = emu_to_pt(find_attr(attrs_raw, "cy"));
            }
            "blip" if self.mode == ShapeKind::Picture => {
                if let Some(id) = find_attr(attrs_raw, "embed") {
                    self.buf.embed_id = id.to_string();
                }
            }
            "tbl" if self.mode == ShapeKind::GraphicFrame && !self_closing => {
                self.tbl = TableState::InTable;
            }
            "tr" if self.tbl == TableState::InTable && !self_closing => {
                self.tbl = TableState::InRow;
                self.buf.current_row.clear();
            }
            "tc" if self.tbl == TableState::InRow && !self_closing => {
                self.tbl = TableState::InCell;
                self.buf.current_cell.clear();
            }
            "p" if (self.mode == ShapeKind::TextBox || self.tbl == TableState::InCell)
                && !self_closing =>
            {
                self.text = TextState::InParagraph;
                self.buf.current_p.clear();
            }
            "t" if self.text == TextState::InParagraph && !self_closing => {
                self.text = TextState::InRunText;
            }
            _ => {}
        }
    }

    fn on_end(&mut self, name: &str) {
        match local_name(name) {
            "t" if self.text == TextState::InRunText => self.text = TextState::InParagraph,
            "p" if self.text != TextState::Outside => {
                if self.tbl == TableState::InCell {
                    if !self.buf.current_cell.is_empty() && !self.buf.current_p.is_empty() {
                        self.buf.current_cell.push(' ');
                    }
                    self.buf.current_cell.push_str(self.buf.current_p.trim());
                } else if self.mode == ShapeKind::TextBox {
                    let txt = self.buf.current_p.trim();
                    if !txt.is_empty() {
                        self.buf.paragraphs.push(txt.to_string());
                    }
                }
                self.buf.current_p.clear();
                self.text = TextState::Outside;
            }
            "tc" if self.tbl == TableState::InCell => {
                self.buf
                    .current_row
                    .push(std::mem::take(&mut self.buf.current_cell));
                self.tbl = TableState::InRow;
            }
            "tr" if self.tbl == TableState::InRow => {
                self.buf
                    .rows
                    .push(std::mem::take(&mut self.buf.current_row));
                self.tbl = TableState::InTable;
            }
            "tbl" if self.tbl != TableState::Outside => self.tbl = TableState::Outside,
            "sp" if self.mode == ShapeKind::TextBox => {
                if !self.buf.paragraphs.is_empty() {
                    self.text_boxes.push(PptxStreamTextBox {
                        x: self.buf.x,
                        y: self.buf.y,
                        width: self.buf.width,
                        height: self.buf.height,
                        paragraphs: std::mem::take(&mut self.buf.paragraphs),
                    });
                }
                self.mode = ShapeKind::None;
            }
            "pic" if self.mode == ShapeKind::Picture => {
                if !self.buf.embed_id.is_empty() {
                    self.images.push(PptxStreamImage {
                        x: self.buf.x,
                        y: self.buf.y,
                        width: self.buf.width,
                        height: self.buf.height,
                        embed_id: std::mem::take(&mut self.buf.embed_id),
                    });
                }
                self.mode = ShapeKind::None;
            }
            "graphicFrame" if self.mode == ShapeKind::GraphicFrame => {
                if !self.buf.rows.is_empty() {
                    self.tables.push(PptxStreamTable {
                        x: self.buf.x,
                        y: self.buf.y,
                        width: self.buf.width,
                        height: self.buf.height,
                        rows: std::mem::take(&mut self.buf.rows),
                    });
                }
                self.mode = ShapeKind::None;
                self.tbl = TableState::Outside;
            }
            _ => {}
        }
    }
}

/// Streams a PPTX slide XML (`ppt/slides/slide*.xml`) into text boxes, tables, and image refs.
pub fn parse_pptx_stream_xml(
    slide_index: u32,
    xml: &str,
) -> Result<PptxStreamSlide, XmlStreamError> {
    let mut tok = XmlStreamTokenizer::new(xml)?;
    let mut cur = PptxCursor::default();
    while let Some(token) = tok.next_token()? {
        match token {
            XmlToken::StartElement {
                name,
                attrs_raw,
                self_closing,
            } => cur.on_start(name, attrs_raw, self_closing),
            XmlToken::EndElement { name } => cur.on_end(name),
            XmlToken::Text(t) if cur.text == TextState::InRunText => {
                cur.buf
                    .current_p
                    .push_str(&decode_entities_bounded(t, &mut cur.entity_budget)?);
            }
            XmlToken::CData(t) if cur.text == TextState::InRunText => {
                cur.buf.current_p.push_str(t);
            }
            XmlToken::Text(_) | XmlToken::CData(_) => {}
        }
    }
    Ok(PptxStreamSlide {
        slide_index,
        text_boxes: cur.text_boxes,
        tables: cur.tables,
        images: cur.images,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_pptx_slide_coords_tables_and_images() {
        let xml = r#"<p:sld><p:cSld><p:spTree>
          <p:sp><p:spPr><a:xfrm><a:off x="127000" y="254000"/><a:ext cx="1270000" cy="635000"/></a:xfrm></p:spPr>
            <p:txBody><a:p><a:r><a:t>슬라이드 제목</a:t></a:r></a:p></p:txBody></p:sp>
          <p:pic><p:blipFill><a:blip r:embed="rId2"/></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="254000" cy="127000"/></a:xfrm></p:spPr></p:pic>
          <p:graphicFrame><p:xfrm><a:off x="12700" y="12700"/><a:ext cx="254000" cy="127000"/></p:xfrm>
            <a:graphic><a:graphicData><a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>표 값</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic>
          </p:graphicFrame>
        </p:spTree></p:cSld></p:sld>"#;
        let slide = parse_pptx_stream_xml(0, xml).expect("slide");
        assert_eq!(slide.text_boxes.len(), 1);
        assert!((slide.text_boxes[0].x - 10.0).abs() < 0.01);
        assert!((slide.text_boxes[0].width - 100.0).abs() < 0.01);
        assert_eq!(slide.text_boxes[0].paragraphs, vec!["슬라이드 제목"]);
        assert_eq!(slide.images.len(), 1);
        assert_eq!(slide.images[0].embed_id, "rId2");
        assert_eq!(slide.tables.len(), 1);
        assert_eq!(slide.tables[0].rows, vec![vec!["표 값".to_string()]]);
    }
}
