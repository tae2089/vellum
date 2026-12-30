//! Streaming parser for `xl/styles.xml` (fonts, fills, borders, numFmts, cellXfs, dxfs, tableStyles) (#3872, #3873).

use std::collections::HashMap;

use crate::xlsx::colors::{default_indexed_colors, normalize_argb, parse_theme_slots};
use crate::xlsx::numfmt_round::is_valid_numfmt_code;
use crate::xlsx::styles_dxf::{DxfAcc, TableStylesAcc};
use crate::xlsx::styles_handlers::{handle_border_start, handle_fill_start, handle_font_start};
use crate::xlsx::styles_parts::{
    FillBuilder, apply_xf_alignment, build_xf_from_attrs, inherit_style_xf,
};
pub use crate::xlsx::styles_parts::{
    FillEntry, FontEntry, ParsedStyles, XlsxStyleInfo, parse_underline_attr,
};
use crate::xlsx::types::XlsxCellBorders;
use crate::xlsx::types_extra::XlsxDxfStyle;
use crate::xml_stream::{
    XmlStreamTokenizer, XmlToken, decode_entities_bounded, find_attr, local_name,
};

#[derive(PartialEq, Eq)]
enum Section {
    Root,
    NumFmts,
    Fonts,
    Fills,
    Borders,
    CellStyleXfs,
    CellXfs,
    Dxfs,
    TableStyles,
    IndexedColors,
}

struct StyleParseState {
    custom_formats: HashMap<u32, String>,
    rejected_num_fmts: usize,
    fonts: Vec<FontEntry>,
    fills: Vec<FillEntry>,
    borders: Vec<Option<XlsxCellBorders>>,
    style_xfs: Vec<XlsxStyleInfo>,
    xfs: Vec<XlsxStyleInfo>,
    dxfs: Vec<XlsxDxfStyle>,
    table_styles: TableStylesAcc,
    theme_slots: Vec<String>,
    indexed_colors: Vec<String>,
    has_cell_xfs: bool,
    section: Section,
    skip_depth: usize,
    idx_color_pos: usize,
    entity_budget: usize,
    cur_font: Option<FontEntry>,
    cur_fill: Option<FillBuilder>,
    cur_border: Option<XlsxCellBorders>,
    cur_border_side: Option<&'static str>,
    cur_xf: Option<XlsxStyleInfo>,
    cur_dxf: Option<DxfAcc>,
}

impl StyleParseState {
    #[allow(clippy::too_many_lines)]
    fn handle_start(&mut self, ln: &str, attrs: &str, self_closing: bool) {
        if self.skip_depth > 0 {
            if !self_closing {
                self.skip_depth += 1;
            }
            return;
        }
        if self.section == Section::Root {
            match ln {
                "numFmts" if !self_closing => self.section = Section::NumFmts,
                "fonts" if !self_closing => self.section = Section::Fonts,
                "fills" if !self_closing => self.section = Section::Fills,
                "borders" if !self_closing => self.section = Section::Borders,
                "cellXfs" if !self_closing => {
                    self.has_cell_xfs = true;
                    self.section = Section::CellXfs;
                }
                "dxfs" if !self_closing => self.section = Section::Dxfs,
                "tableStyles" => {
                    self.table_styles.begin_root(attrs, &mut self.entity_budget);
                    if !self_closing {
                        self.section = Section::TableStyles;
                    }
                }
                "indexedColors" if !self_closing => self.section = Section::IndexedColors,
                "cellStyleXfs" if !self_closing => self.section = Section::CellStyleXfs,
                _ => {}
            }
            return;
        }
        match self.section {
            Section::NumFmts if ln == "numFmt" => {
                if let (Some(id_s), Some(code_raw)) =
                    (find_attr(attrs, "numFmtId"), find_attr(attrs, "formatCode"))
                    && let Ok(id) = id_s.trim().parse::<u32>()
                {
                    let code = decode_entities_bounded(code_raw, &mut self.entity_budget)
                        .unwrap_or_else(|_| code_raw.to_string());
                    if is_valid_numfmt_code(&code) {
                        self.custom_formats.insert(id, code);
                    } else {
                        self.rejected_num_fmts += 1;
                    }
                }
            }
            Section::IndexedColors if ln == "rgbColor" => {
                if let Some(hex) = normalize_argb(find_attr(attrs, "rgb")) {
                    if self.idx_color_pos < self.indexed_colors.len() {
                        self.indexed_colors[self.idx_color_pos] = hex;
                    } else {
                        self.indexed_colors.push(hex);
                    }
                }
                self.idx_color_pos += 1;
            }
            Section::Fonts => handle_font_start(
                &mut self.fonts,
                &mut self.cur_font,
                ln,
                attrs,
                self_closing,
                &self.theme_slots,
                &self.indexed_colors,
                &mut self.entity_budget,
            ),
            Section::Fills => handle_fill_start(
                &mut self.fills,
                &mut self.cur_fill,
                ln,
                attrs,
                self_closing,
                &self.theme_slots,
                &self.indexed_colors,
            ),
            Section::Borders => handle_border_start(
                &mut self.borders,
                &mut self.cur_border,
                &mut self.cur_border_side,
                ln,
                attrs,
                self_closing,
                &self.theme_slots,
                &self.indexed_colors,
            ),
            Section::CellStyleXfs => {
                if ln == "xf" {
                    let xf = build_xf_from_attrs(attrs, &self.fonts, &self.fills, &self.borders);
                    if self_closing {
                        self.style_xfs.push(xf);
                    } else {
                        self.cur_xf = Some(xf);
                    }
                } else if let Some(xf) = self.cur_xf.as_mut()
                    && ln == "alignment"
                {
                    apply_xf_alignment(xf, attrs);
                }
            }
            Section::CellXfs => {
                if ln == "xf" {
                    let mut xf =
                        build_xf_from_attrs(attrs, &self.fonts, &self.fills, &self.borders);
                    if let Some(base) = find_attr(attrs, "xfId")
                        .and_then(|s| s.parse::<usize>().ok())
                        .and_then(|id| self.style_xfs.get(id))
                    {
                        inherit_style_xf(&mut xf, base, attrs);
                    }
                    if self_closing {
                        self.xfs.push(xf);
                    } else {
                        self.cur_xf = Some(xf);
                    }
                } else if let Some(xf) = self.cur_xf.as_mut() {
                    if ln == "alignment" {
                        apply_xf_alignment(xf, attrs);
                    } else if ln == "xfComplement" {
                        xf.checkbox = true;
                    }
                }
            }
            Section::Dxfs => {
                if ln == "dxf" {
                    if self_closing {
                        self.dxfs.push(XlsxDxfStyle::default());
                    } else {
                        self.cur_dxf = Some(DxfAcc::default());
                    }
                } else if let Some(dxf) = self.cur_dxf.as_mut() {
                    dxf.handle_start(
                        ln,
                        attrs,
                        self_closing,
                        &self.custom_formats,
                        &self.theme_slots,
                        &self.indexed_colors,
                        &mut self.entity_budget,
                    );
                }
            }
            Section::TableStyles => {
                self.table_styles.handle_start(
                    ln,
                    attrs,
                    self_closing,
                    &self.dxfs,
                    &mut self.entity_budget,
                );
            }
            _ => {}
        }
    }

    fn handle_end(&mut self, ln: &str) {
        if self.skip_depth > 0 {
            self.skip_depth -= 1;
            if self.skip_depth == 0 {
                self.section = Section::Root;
            }
            return;
        }
        match self.section {
            Section::NumFmts if ln == "numFmts" => self.section = Section::Root,
            Section::IndexedColors if ln == "indexedColors" => self.section = Section::Root,
            Section::Fonts if ln == "font" => {
                if let Some(f) = self.cur_font.take() {
                    self.fonts.push(f);
                }
            }
            Section::Fonts if ln == "fonts" => self.section = Section::Root,
            Section::Fills if ln == "fill" => {
                if let Some(fl) = self.cur_fill.take() {
                    self.fills.push(fl.finish());
                }
            }
            Section::Fills if ln == "fills" => self.section = Section::Root,
            Section::Borders if ln == "border" => {
                if let Some(b) = self.cur_border.take() {
                    self.borders.push(b.has_any_side().then_some(b));
                }
                self.cur_border_side = None;
            }
            Section::Borders
                if matches!(
                    ln,
                    "top" | "right" | "bottom" | "left" | "diagonal" | "horizontal" | "vertical"
                ) =>
            {
                self.cur_border_side = None;
            }
            Section::Borders if ln == "borders" => self.section = Section::Root,
            Section::CellStyleXfs if ln == "xf" => {
                if let Some(xf) = self.cur_xf.take() {
                    self.style_xfs.push(xf);
                }
            }
            Section::CellStyleXfs if ln == "cellStyleXfs" => self.section = Section::Root,
            Section::CellXfs if ln == "xf" => {
                if let Some(xf) = self.cur_xf.take() {
                    self.xfs.push(xf);
                }
            }
            Section::CellXfs if ln == "cellXfs" => self.section = Section::Root,
            Section::Dxfs if ln == "dxf" => {
                if let Some(d) = self.cur_dxf.take() {
                    self.dxfs.push(d.finish());
                }
            }
            Section::Dxfs if ln == "dxfs" => self.section = Section::Root,
            Section::Dxfs => {
                if let Some(d) = self.cur_dxf.as_mut() {
                    d.handle_end(ln);
                }
            }
            Section::TableStyles if ln == "tableStyles" => self.section = Section::Root,
            Section::TableStyles => self.table_styles.handle_end(ln),
            _ => {}
        }
    }
}

#[must_use]
pub fn parse_xlsx_styles(styles_xml: Option<&str>, theme_xml: Option<&str>) -> ParsedStyles {
    let theme_slots = parse_theme_slots(theme_xml);
    let indexed_colors = default_indexed_colors();
    let Some(xml) = styles_xml else {
        return ParsedStyles {
            theme_slots,
            indexed_colors,
            ..Default::default()
        };
    };
    let Ok(mut tok) = XmlStreamTokenizer::new(xml) else {
        return ParsedStyles {
            theme_slots,
            indexed_colors,
            ..Default::default()
        };
    };

    let mut st = StyleParseState {
        custom_formats: HashMap::new(),
        rejected_num_fmts: 0,
        fonts: Vec::new(),
        fills: Vec::new(),
        borders: Vec::new(),
        style_xfs: Vec::new(),
        xfs: Vec::new(),
        dxfs: Vec::new(),
        table_styles: TableStylesAcc::default(),
        theme_slots,
        indexed_colors,
        has_cell_xfs: false,
        section: Section::Root,
        skip_depth: 0,
        idx_color_pos: 0,
        entity_budget: 0,
        cur_font: None,
        cur_fill: None,
        cur_border: None,
        cur_border_side: None,
        cur_xf: None,
        cur_dxf: None,
    };

    while let Ok(Some(token)) = tok.next_token() {
        match token {
            XmlToken::StartElement {
                name,
                attrs_raw: attrs,
                self_closing,
            } => {
                st.handle_start(local_name(name), attrs, self_closing);
            }
            XmlToken::EndElement { name } => st.handle_end(local_name(name)),
            _ => {}
        }
    }

    let normal_color = st.xfs.first().and_then(|xf| xf.color.clone());
    let table_styles = st
        .has_cell_xfs
        .then(|| st.table_styles.into_catalog(normal_color));

    ParsedStyles {
        xfs: st.xfs,
        custom_formats: st.custom_formats,
        rejected_num_fmts: st.rejected_num_fmts,
        theme_slots: st.theme_slots,
        indexed_colors: st.indexed_colors,
        dxfs: st.dxfs,
        table_styles,
        locale: None,
    }
}
