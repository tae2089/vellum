//! Streaming byte-slice PPTX (`ppt/slides/slide*.xml`) parser.

use crate::pptx_stream_types::{GroupTransform, crop_unit, emu_to_pt};
pub use crate::pptx_stream_types::{
    PptxStreamConnector, PptxStreamCrop, PptxStreamImage, PptxStreamSlide, PptxStreamTable,
    PptxStreamTextBox,
};
use crate::xml_stream::{
    XmlStreamError, XmlStreamTokenizer, XmlToken, decode_entities_bounded, find_attr, local_name,
};

#[derive(Default, PartialEq, Eq)]
enum ShapeKind {
    #[default]
    None,
    TextBox,
    Picture,
    Connector,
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
    hidden: bool,
    paragraphs: Vec<String>,
    current_p: String,
    rows: Vec<Vec<String>>,
    current_row: Vec<String>,
    current_cell: String,
    embed_id: String,
    src_rect: Option<PptxStreamCrop>,
    stroke_color: String,
    stroke_width: f64,
}

#[derive(Default)]
struct PptxCursor {
    mode: ShapeKind,
    tbl: TableState,
    text: TextState,
    in_grp_pr: bool,
    in_xfrm: bool,
    groups: Vec<GroupTransform>,
    buf: PptxShapeBuf,
    text_boxes: Vec<PptxStreamTextBox>,
    tables: Vec<PptxStreamTable>,
    images: Vec<PptxStreamImage>,
    connectors: Vec<PptxStreamConnector>,
    entity_budget: usize,
}

impl PptxCursor {
    fn resolve_rect(&self) -> (f64, f64, f64, f64) {
        let mut rect = (self.buf.x, self.buf.y, self.buf.width, self.buf.height);
        for g in self.groups.iter().rev() {
            rect = g.apply(rect);
        }
        rect
    }

    fn on_xfrm_child(&mut self, ln: &str, attrs_raw: &str) {
        if self.in_grp_pr
            && let Some(g) = self.groups.last_mut()
        {
            match ln {
                "off" => {
                    g.off_x = emu_to_pt(find_attr(attrs_raw, "x"));
                    g.off_y = emu_to_pt(find_attr(attrs_raw, "y"));
                }
                "ext" => {
                    g.ext_w = emu_to_pt(find_attr(attrs_raw, "cx"));
                    g.ext_h = emu_to_pt(find_attr(attrs_raw, "cy"));
                }
                "chOff" => {
                    g.ch_off_x = emu_to_pt(find_attr(attrs_raw, "x"));
                    g.ch_off_y = emu_to_pt(find_attr(attrs_raw, "y"));
                }
                "chExt" => {
                    g.ch_ext_w = emu_to_pt(find_attr(attrs_raw, "cx"));
                    g.ch_ext_h = emu_to_pt(find_attr(attrs_raw, "cy"));
                }
                _ => {}
            }
            return;
        }
        if self.mode != ShapeKind::None {
            match ln {
                "off" => {
                    self.buf.x = emu_to_pt(find_attr(attrs_raw, "x"));
                    self.buf.y = emu_to_pt(find_attr(attrs_raw, "y"));
                }
                "ext" => {
                    self.buf.width = emu_to_pt(find_attr(attrs_raw, "cx"));
                    self.buf.height = emu_to_pt(find_attr(attrs_raw, "cy"));
                }
                _ => {}
            }
        }
    }

    fn on_start(&mut self, name: &str, attrs_raw: &str, self_closing: bool) {
        let ln = local_name(name);
        match ln {
            "grpSp" if !self_closing => self.groups.push(GroupTransform::default()),
            "grpSpPr" if !self_closing && !self.groups.is_empty() => self.in_grp_pr = true,
            "xfrm" if !self_closing => self.in_xfrm = true,
            "sp" if !self_closing => {
                self.mode = ShapeKind::TextBox;
                self.buf = PptxShapeBuf::default();
            }
            "pic" if !self_closing => {
                self.mode = ShapeKind::Picture;
                self.buf = PptxShapeBuf::default();
            }
            "cxnSp" if !self_closing => {
                self.mode = ShapeKind::Connector;
                self.buf = PptxShapeBuf::default();
            }
            "graphicFrame" if !self_closing => {
                self.mode = ShapeKind::GraphicFrame;
                self.buf = PptxShapeBuf::default();
            }
            "cNvPr" if self.mode != ShapeKind::None => {
                if let Some(h) = find_attr(attrs_raw, "hidden")
                    && (h == "1" || h.eq_ignore_ascii_case("true"))
                {
                    self.buf.hidden = true;
                }
            }
            "off" | "ext" | "chOff" | "chExt" if self.in_xfrm => {
                self.on_xfrm_child(ln, attrs_raw);
            }
            "blip" if self.mode == ShapeKind::Picture => {
                if let Some(id) = find_attr(attrs_raw, "embed") {
                    self.buf.embed_id = id.to_string();
                }
            }
            "srcRect" if self.mode == ShapeKind::Picture => {
                let l = crop_unit(find_attr(attrs_raw, "l"));
                let t = crop_unit(find_attr(attrs_raw, "t"));
                let r = crop_unit(find_attr(attrs_raw, "r"));
                let b = crop_unit(find_attr(attrs_raw, "b"));
                if l > 0.0 || t > 0.0 || r > 0.0 || b > 0.0 {
                    self.buf.src_rect = Some(PptxStreamCrop { l, t, r, b });
                }
            }
            "ln" if self.mode == ShapeKind::Connector => {
                self.buf.stroke_width = emu_to_pt(find_attr(attrs_raw, "w")).max(0.75);
            }
            "srgbClr" if self.mode == ShapeKind::Connector => {
                if let Some(v) = find_attr(attrs_raw, "val") {
                    self.buf.stroke_color = format!("#{v}");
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

    fn flush_shape(&mut self, name: &str) {
        if self.buf.hidden
            && matches!(
                (name, &self.mode),
                ("sp", ShapeKind::TextBox)
                    | ("pic", ShapeKind::Picture)
                    | ("cxnSp", ShapeKind::Connector)
                    | ("graphicFrame", ShapeKind::GraphicFrame)
            )
        {
            self.mode = ShapeKind::None;
            self.tbl = TableState::Outside;
            return;
        }
        match name {
            "sp" if self.mode == ShapeKind::TextBox => {
                if !self.buf.paragraphs.is_empty() {
                    let (x, y, width, height) = self.resolve_rect();
                    self.text_boxes.push(PptxStreamTextBox {
                        x,
                        y,
                        width,
                        height,
                        paragraphs: std::mem::take(&mut self.buf.paragraphs),
                    });
                }
                self.mode = ShapeKind::None;
            }
            "pic" if self.mode == ShapeKind::Picture => {
                if !self.buf.embed_id.is_empty() {
                    let (x, y, width, height) = self.resolve_rect();
                    self.images.push(PptxStreamImage {
                        x,
                        y,
                        width,
                        height,
                        embed_id: std::mem::take(&mut self.buf.embed_id),
                        src_rect: self.buf.src_rect.take(),
                    });
                }
                self.mode = ShapeKind::None;
            }
            "cxnSp" if self.mode == ShapeKind::Connector => {
                let (x, y, width, height) = self.resolve_rect();
                self.connectors.push(PptxStreamConnector {
                    x,
                    y,
                    width,
                    height,
                    stroke_color: if self.buf.stroke_color.is_empty() {
                        "#334155".to_string()
                    } else {
                        std::mem::take(&mut self.buf.stroke_color)
                    },
                    stroke_width: if self.buf.stroke_width > 0.0 {
                        self.buf.stroke_width
                    } else {
                        1.0
                    },
                });
                self.mode = ShapeKind::None;
            }
            "graphicFrame" if self.mode == ShapeKind::GraphicFrame => {
                if !self.buf.rows.is_empty() {
                    let (x, y, width, height) = self.resolve_rect();
                    self.tables.push(PptxStreamTable {
                        x,
                        y,
                        width,
                        height,
                        rows: std::mem::take(&mut self.buf.rows),
                    });
                }
                self.mode = ShapeKind::None;
                self.tbl = TableState::Outside;
            }
            _ => {}
        }
    }

    fn on_end(&mut self, name: &str) {
        let ln = local_name(name);
        match ln {
            "xfrm" => self.in_xfrm = false,
            "grpSpPr" => self.in_grp_pr = false,
            "grpSp" => {
                self.groups.pop();
            }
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
            _ => self.flush_shape(ln),
        }
    }
}

/// Streams a PPTX slide XML into text boxes, tables, cropped images, connectors, and groups.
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
        connectors: cur.connectors,
    })
}
