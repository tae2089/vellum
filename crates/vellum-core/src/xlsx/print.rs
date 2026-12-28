//! Single-pass print settings, page breaks, header/footer, and frozen pane capture (#3873).

use std::collections::BTreeSet;

use crate::xlsx::links::try_parse_cell_ref;
use crate::xlsx::types_extra::XlsxFrozenPane;
use crate::xml_stream::{decode_entities_bounded, find_attr};

fn is_on(val: Option<&str>) -> bool {
    matches!(
        val.map(str::trim).map(str::to_ascii_lowercase).as_deref(),
        Some("1" | "true")
    )
}

fn is_off(val: Option<&str>) -> bool {
    matches!(
        val.map(str::trim).map(str::to_ascii_lowercase).as_deref(),
        Some("0" | "false")
    )
}

fn paper_stock(val: Option<&str>) -> Option<&'static str> {
    match val?.trim().parse::<u32>().ok()? {
        1 => Some("letter"),
        5 => Some("legal"),
        8 => Some("a3"),
        9 => Some("a4"),
        11 => Some("a5"),
        13 => Some("jis-b5"),
        _ => None,
    }
}

#[derive(Debug, Default)]
#[allow(clippy::struct_excessive_bools)]
pub struct PrintCapture {
    pub custom_view_depth: usize,
    in_row_breaks: bool,
    in_col_breaks: bool,
    pub(crate) row_breaks: BTreeSet<u32>,
    pub(crate) col_breaks: BTreeSet<u32>,
    has_page_setup: bool,
    pub(crate) orientation: Option<String>,
    pub(crate) paper_size: Option<&'static str>,
    pub(crate) page_order_over_then_down: bool,
    pub(crate) scale: Option<u32>,
    pub(crate) fit_to_width: Option<u32>,
    pub(crate) fit_to_height: Option<u32>,
    pub(crate) first_page_number: Option<i32>,
    pub(crate) use_first_page_number: bool,
    pub(crate) fit_to_page: bool,
    pub(crate) has_margins: bool,
    pub(crate) margin_left: f64,
    pub(crate) margin_right: f64,
    pub(crate) margin_top: f64,
    pub(crate) margin_bottom: f64,
    pub(crate) margin_header: f64,
    pub(crate) margin_footer: f64,
    pub(crate) headings: bool,
    pub(crate) grid_lines: bool,
    in_header_footer: bool,
    pub(crate) hf_different_odd_even: bool,
    pub(crate) hf_different_first: bool,
    pub(crate) hf_scale_with_doc: bool,
    pub(crate) hf_align_with_margins: bool,
    hf_cur_tag: Option<&'static str>,
    hf_buf: String,
    pub(crate) odd_header: String,
    pub(crate) odd_footer: String,
    pub(crate) even_header: String,
    pub(crate) even_footer: String,
    pub(crate) first_header: String,
    pub(crate) first_footer: String,
    pub frozen_pane: Option<XlsxFrozenPane>,
}

impl PrintCapture {
    #[must_use]
    pub fn in_custom_views(&self) -> bool {
        self.custom_view_depth > 0
    }

    #[must_use]
    pub fn wants_text(&self) -> bool {
        self.hf_cur_tag.is_some()
    }

    #[allow(
        clippy::too_many_lines,
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss
    )]
    pub fn handle_start(&mut self, ln: &str, attrs: &str, self_closing: bool) {
        if ln == "customSheetViews" {
            if !self_closing {
                self.custom_view_depth += 1;
            }
            return;
        }
        if self.custom_view_depth > 0 {
            if !self_closing {
                self.custom_view_depth += 1;
            }
            return;
        }
        match ln {
            "pane" if self.frozen_pane.is_none() => {
                let state = find_attr(attrs, "state").map(str::to_ascii_lowercase);
                if matches!(state.as_deref(), Some("frozen" | "frozensplit")) {
                    let cols = find_attr(attrs, "xSplit")
                        .and_then(|s| s.parse::<f64>().ok())
                        .filter(|v| v.is_finite() && *v > 0.0)
                        .map_or(0, |v| v.round() as u32);
                    let rows = find_attr(attrs, "ySplit")
                        .and_then(|s| s.parse::<f64>().ok())
                        .filter(|v| v.is_finite() && *v > 0.0)
                        .map_or(0, |v| v.round() as u32);
                    if rows > 0 || cols > 0 {
                        let (top_row, left_col) = find_attr(attrs, "topLeftCell")
                            .and_then(try_parse_cell_ref)
                            .unwrap_or((rows, cols));
                        self.frozen_pane = Some(XlsxFrozenPane {
                            rows,
                            cols,
                            top_row,
                            left_col,
                        });
                    }
                }
            }
            "rowBreaks" => self.in_row_breaks = !self_closing,
            "colBreaks" => self.in_col_breaks = !self_closing,
            "brk" if self.in_row_breaks || self.in_col_breaks => {
                if is_on(find_attr(attrs, "man"))
                    && let Some(id) = find_attr(attrs, "id").and_then(|s| s.parse::<u32>().ok())
                    && id > 0
                {
                    if self.in_row_breaks {
                        self.row_breaks.insert(id);
                    } else {
                        self.col_breaks.insert(id);
                    }
                }
            }
            "pageSetUpPr" => self.fit_to_page = is_on(find_attr(attrs, "fitToPage")),
            "pageSetup" if !self.has_page_setup => {
                self.has_page_setup = true;
                if let Some(o) = find_attr(attrs, "orientation")
                    && (o == "landscape" || o == "portrait")
                {
                    self.orientation = Some(o.to_string());
                }
                self.paper_size = paper_stock(find_attr(attrs, "paperSize"));
                self.page_order_over_then_down =
                    find_attr(attrs, "pageOrder") == Some("overThenDown");
                self.scale = find_attr(attrs, "scale").and_then(|s| s.parse::<u32>().ok());
                self.fit_to_width =
                    find_attr(attrs, "fitToWidth").and_then(|s| s.parse::<u32>().ok());
                self.fit_to_height =
                    find_attr(attrs, "fitToHeight").and_then(|s| s.parse::<u32>().ok());
                self.first_page_number =
                    find_attr(attrs, "firstPageNumber").and_then(|s| s.parse::<i32>().ok());
                self.use_first_page_number = is_on(find_attr(attrs, "useFirstPageNumber"));
            }
            "pageMargins" if !self.has_margins => {
                self.has_margins = true;
                let parse_in = |k: &str, fb: f64| {
                    find_attr(attrs, k)
                        .and_then(|s| s.parse::<f64>().ok())
                        .filter(|v| v.is_finite())
                        .map_or(fb, |v| v.max(0.0))
                };
                self.margin_left = parse_in("left", 0.0);
                self.margin_right = parse_in("right", 0.0);
                self.margin_top = parse_in("top", 0.0);
                self.margin_bottom = parse_in("bottom", 0.0);
                self.margin_header = parse_in("header", 0.3);
                self.margin_footer = parse_in("footer", 0.3);
            }
            "printOptions" => {
                if is_on(find_attr(attrs, "headings")) {
                    self.headings = true;
                }
                let gl_set = find_attr(attrs, "gridLinesSet");
                if is_on(find_attr(attrs, "gridLines")) && (gl_set.is_none() || is_on(gl_set)) {
                    self.grid_lines = true;
                }
            }
            "headerFooter" if !self_closing => {
                self.in_header_footer = true;
                self.hf_different_odd_even = is_on(find_attr(attrs, "differentOddEven"));
                self.hf_different_first = is_on(find_attr(attrs, "differentFirst"));
                self.hf_scale_with_doc = !is_off(find_attr(attrs, "scaleWithDoc"));
                self.hf_align_with_margins = !is_off(find_attr(attrs, "alignWithMargins"));
            }
            "oddHeader" | "oddFooter" | "evenHeader" | "evenFooter" | "firstHeader"
            | "firstFooter"
                if self.in_header_footer && !self_closing =>
            {
                self.hf_buf.clear();
                self.hf_cur_tag = Some(match ln {
                    "oddHeader" => "oddHeader",
                    "oddFooter" => "oddFooter",
                    "evenHeader" => "evenHeader",
                    "evenFooter" => "evenFooter",
                    "firstHeader" => "firstHeader",
                    _ => "firstFooter",
                });
            }
            _ => {}
        }
    }

    pub fn handle_text(&mut self, text: &str, is_cdata: bool, entity_budget: &mut usize) {
        if self.hf_cur_tag.is_none() {
            return;
        }
        if is_cdata {
            self.hf_buf.push_str(text);
        } else {
            let decoded =
                decode_entities_bounded(text, entity_budget).unwrap_or_else(|_| text.to_string());
            self.hf_buf.push_str(&decoded);
        }
    }

    pub fn handle_end(&mut self, ln: &str) {
        if self.custom_view_depth > 0 {
            self.custom_view_depth -= 1;
            return;
        }
        match ln {
            "rowBreaks" => self.in_row_breaks = false,
            "colBreaks" => self.in_col_breaks = false,
            "headerFooter" => {
                self.in_header_footer = false;
                self.hf_cur_tag = None;
            }
            "oddHeader" | "oddFooter" | "evenHeader" | "evenFooter" | "firstHeader"
            | "firstFooter" => {
                if let Some(tag) = self.hf_cur_tag.take() {
                    let s = std::mem::take(&mut self.hf_buf);
                    match tag {
                        "oddHeader" => self.odd_header = s,
                        "oddFooter" => self.odd_footer = s,
                        "evenHeader" => self.even_header = s,
                        "evenFooter" => self.even_footer = s,
                        "firstHeader" => self.first_header = s,
                        "firstFooter" => self.first_footer = s,
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
}
