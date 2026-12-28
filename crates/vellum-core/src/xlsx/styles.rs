//! Streaming parser for `xl/styles.xml` (fonts, fills, borders, numFmts, cellXfs) (#3872).

use std::collections::{BTreeMap, HashMap};

use crate::xlsx::colors::{
    default_indexed_colors, normalize_argb, parse_theme_slots, resolve_color_attrs,
};
use crate::xlsx::styles_parts::{
    FillBuilder, apply_xf_alignment, build_xf_from_attrs, get_border_side_mut, is_enabled_flag,
    set_border_side,
};
pub use crate::xlsx::styles_parts::{
    FillEntry, FontEntry, ParsedStyles, XlsxStyleInfo, parse_underline_attr,
};
use crate::xlsx::types::{
    XlsxBorderSide, XlsxCellBorders, XlsxGradientStop, XlsxTableStyleCatalogStub,
};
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
    CellXfs,
    IndexedColors,
    Other,
}

struct StyleParseState {
    custom_formats: HashMap<u32, String>,
    fonts: Vec<FontEntry>,
    fills: Vec<FillEntry>,
    borders: Vec<Option<XlsxCellBorders>>,
    xfs: Vec<XlsxStyleInfo>,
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
}

impl StyleParseState {
    fn handle_font_start(&mut self, ln: &str, attrs: &str, self_closing: bool) {
        if ln == "font" {
            if self_closing {
                self.fonts.push(FontEntry::default());
            } else {
                self.cur_font = Some(FontEntry::default());
            }
            return;
        }
        let Some(f) = self.cur_font.as_mut() else {
            return;
        };
        match ln {
            "b" => f.bold = is_enabled_flag(attrs),
            "i" => f.italic = is_enabled_flag(attrs),
            "u" => f.underline = parse_underline_attr(attrs),
            "strike" => f.strike = is_enabled_flag(attrs),
            "sz" => {
                if let Some(v) = find_attr(attrs, "val").and_then(|s| s.parse::<f64>().ok())
                    && v.is_finite()
                    && v > 0.0
                {
                    f.font_size = Some(v);
                }
            }
            "name" => {
                if let Some(v) = find_attr(attrs, "val") {
                    f.font_name = Some(
                        decode_entities_bounded(v, &mut self.entity_budget)
                            .unwrap_or_else(|_| v.to_string()),
                    );
                }
            }
            "color" => {
                f.color = resolve_color_attrs(attrs, &self.theme_slots, &self.indexed_colors);
            }
            "vertAlign" => {
                if let Some(v) = find_attr(attrs, "val") {
                    let lc = v.to_ascii_lowercase();
                    if lc == "superscript" || lc == "subscript" {
                        f.font_vert_align = Some(lc);
                    }
                }
            }
            _ => {}
        }
    }

    fn handle_fill_start(&mut self, ln: &str, attrs: &str, self_closing: bool) {
        if ln == "fill" {
            if self_closing {
                self.fills.push(FillEntry::default());
            } else {
                self.cur_fill = Some(FillBuilder::default());
            }
            return;
        }
        let Some(fl) = self.cur_fill.as_mut() else {
            return;
        };
        match ln {
            "patternFill" => {
                fl.pat_type = Some(
                    find_attr(attrs, "patternType")
                        .unwrap_or("")
                        .to_ascii_lowercase(),
                );
            }
            "fgColor" => {
                fl.has_fg = true;
                fl.fg = resolve_color_attrs(attrs, &self.theme_slots, &self.indexed_colors);
            }
            "bgColor" => {
                fl.has_bg = true;
                fl.bg = resolve_color_attrs(attrs, &self.theme_slots, &self.indexed_colors);
            }
            "gradientFill" => {
                fl.grad_degree = find_attr(attrs, "degree")
                    .and_then(|s| s.parse::<f64>().ok())
                    .or(Some(0.0));
            }
            "stop" => {
                fl.cur_stop_pos = find_attr(attrs, "position").and_then(|s| s.parse::<f64>().ok());
            }
            "color" => {
                if let (Some(pos), Some(color)) = (
                    fl.cur_stop_pos,
                    resolve_color_attrs(attrs, &self.theme_slots, &self.indexed_colors),
                ) {
                    fl.grad_stops.push(XlsxGradientStop {
                        position: pos,
                        color,
                    });
                }
            }
            _ => {}
        }
    }

    fn handle_border_start(&mut self, ln: &str, attrs: &str, self_closing: bool) {
        if ln == "border" {
            let mut b = XlsxCellBorders::default();
            if matches!(
                find_attr(attrs, "diagonalUp")
                    .map(str::to_ascii_lowercase)
                    .as_deref(),
                Some("1" | "true")
            ) {
                b.diagonal_up = Some(true);
            }
            if matches!(
                find_attr(attrs, "diagonalDown")
                    .map(str::to_ascii_lowercase)
                    .as_deref(),
                Some("1" | "true")
            ) {
                b.diagonal_down = Some(true);
            }
            if self_closing {
                self.borders.push(None);
            } else {
                self.cur_border = Some(b);
            }
            return;
        }
        let Some(b) = self.cur_border.as_mut() else {
            return;
        };
        if let Some(side_name) = match ln {
            "top" => Some("top"),
            "right" => Some("right"),
            "bottom" => Some("bottom"),
            "left" => Some("left"),
            "diagonal" => Some("diagonal"),
            "horizontal" => Some("horizontal"),
            "vertical" => Some("vertical"),
            _ => None,
        } {
            let style = find_attr(attrs, "style").unwrap_or("").to_ascii_lowercase();
            if !style.is_empty() && style != "none" {
                let side = XlsxBorderSide { style, color: None };
                set_border_side(b, side_name, side);
                if !self_closing {
                    self.cur_border_side = Some(side_name);
                }
            }
        } else if ln == "color"
            && let (Some(side_name), Some(color)) = (
                self.cur_border_side,
                resolve_color_attrs(attrs, &self.theme_slots, &self.indexed_colors),
            )
            && let Some(side) = get_border_side_mut(b, side_name)
        {
            side.color = Some(color);
        }
    }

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
                "indexedColors" if !self_closing => self.section = Section::IndexedColors,
                "cellStyleXfs" | "dxfs" if !self_closing => {
                    self.section = Section::Other;
                    self.skip_depth = 1;
                }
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
                    if code.len() <= 256 {
                        self.custom_formats.insert(id, code);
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
            Section::Fonts => self.handle_font_start(ln, attrs, self_closing),
            Section::Fills => self.handle_fill_start(ln, attrs, self_closing),
            Section::Borders => self.handle_border_start(ln, attrs, self_closing),
            Section::CellXfs => {
                if ln == "xf" {
                    let xf = build_xf_from_attrs(attrs, &self.fonts, &self.fills, &self.borders);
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
            Section::CellXfs if ln == "xf" => {
                if let Some(xf) = self.cur_xf.take() {
                    self.xfs.push(xf);
                }
            }
            Section::CellXfs if ln == "cellXfs" => self.section = Section::Root,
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
        fonts: Vec::new(),
        fills: Vec::new(),
        borders: Vec::new(),
        xfs: Vec::new(),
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
    };

    while let Ok(Some(token)) = tok.next_token() {
        match token {
            XmlToken::StartElement {
                name,
                attrs_raw: attrs,
                self_closing,
            } => st.handle_start(local_name(name), attrs, self_closing),
            XmlToken::EndElement { name } => st.handle_end(local_name(name)),
            _ => {}
        }
    }

    let table_styles = st.has_cell_xfs.then(|| XlsxTableStyleCatalogStub {
        custom: BTreeMap::new(),
        default_name: None,
        default_pivot_name: None,
        normal_color: st.xfs.first().and_then(|xf| xf.color.clone()),
    });

    ParsedStyles {
        xfs: st.xfs,
        custom_formats: st.custom_formats,
        theme_slots: st.theme_slots,
        indexed_colors: st.indexed_colors,
        table_styles,
    }
}
