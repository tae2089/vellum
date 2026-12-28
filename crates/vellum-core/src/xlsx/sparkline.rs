//! Single-pass `<x14:sparklineGroups>` parser (#3874).

use std::collections::HashMap;

use serde_json::{Map, Value};

use crate::xlsx::colors::{DEFAULT_THEME_SLOTS, resolve_color_attrs};
use crate::xlsx::sheet_meta::is_truthy_attr;
use crate::xlsx_stream::{XLSX_MAX_COLS, XLSX_MAX_ROWS, parse_cell_ref};
use crate::xml_stream::{decode_entities_bounded, find_attr};

const PX_PER_POINT: f64 = 96.0 / 72.0;
const DEFAULT_LINE_WEIGHT_PT: f64 = 0.75;

pub fn parse_range_ref(raw: &str) -> Option<(Option<String>, u32, u32, u32, u32)> {
    let s = raw.trim();
    let (sheet, cell_part) = if let Some(excl) = s.rfind('!') {
        let sh = s[..excl].trim().trim_matches('\'').replace("''", "'");
        (Some(sh), s[excl + 1..].trim())
    } else {
        (None, s)
    };
    let mut parts = cell_part.split(':');
    let a = parts.next()?.trim().replace('$', "");
    let b = parts
        .next()
        .map_or_else(|| a.clone(), |p| p.trim().replace('$', ""));
    if parts.next().is_some() || a.is_empty() || b.is_empty() {
        return None;
    }
    let is_valid = |p: &str| {
        let letters = p.bytes().take_while(u8::is_ascii_alphabetic).count();
        letters > 0
            && letters <= 3
            && letters < p.len()
            && p[letters..].bytes().all(|b| b.is_ascii_digit())
    };
    if !is_valid(&a) || !is_valid(&b) {
        return None;
    }
    let (r1, c1) = parse_cell_ref(&a);
    let (r2, c2) = parse_cell_ref(&b);
    Some((sheet, r1.min(r2), c1.min(c2), r1.max(r2), c1.max(c2)))
}

#[derive(Debug, Clone)]
pub struct ParsedSparkline {
    pub row: u32,
    pub col: u32,
    pub kind: String,
    pub source: String,
    pub display_hidden: bool,
    pub style: Value,
}

#[derive(Debug, Default)]
#[allow(clippy::struct_excessive_bools)]
struct SparklineGroupAcc {
    kind: String,
    display_hidden: bool,
    empty_cells: String,
    right_to_left: bool,
    line_width: f64,
    manual_min: Option<f64>,
    manual_max: Option<f64>,
    shared_min: bool,
    shared_max: bool,
    flag_negative: bool,
    flag_markers: bool,
    flag_first: bool,
    flag_last: bool,
    flag_high: bool,
    flag_low: bool,
    flag_axis: bool,
    colors: HashMap<String, String>,
    items: Vec<(String, String)>,
}

#[derive(Debug, Default)]
pub struct SparklineState {
    in_group: bool,
    in_item: bool,
    part: u8,
    cur_f: String,
    cur_sqref: String,
    group: SparklineGroupAcc,
    out: Vec<ParsedSparkline>,
}

fn num_attr(attrs: &str, name: &str) -> Option<f64> {
    find_attr(attrs, name)
        .and_then(|s| s.trim().parse::<f64>().ok())
        .filter(|v| v.is_finite())
}

fn manual_bound(attrs: &str, end: &str) -> Option<f64> {
    let axis_attr = if end == "Min" {
        "minAxisType"
    } else {
        "maxAxisType"
    };
    if let Some(axis) = find_attr(attrs, axis_attr)
        && axis != "custom"
    {
        return None;
    }
    let key = if end == "Min" {
        "manualMin"
    } else {
        "manualMax"
    };
    num_attr(attrs, key)
}

impl SparklineState {
    #[must_use]
    pub fn is_active(&self) -> bool {
        self.in_group
    }

    pub fn handle_start(
        &mut self,
        ln: &str,
        attrs: &str,
        self_closing: bool,
        theme_slots: &[String],
        indexed: &[String],
    ) {
        if ln == "sparklineGroup" {
            let raw_type = find_attr(attrs, "type").map_or_default(str::to_ascii_lowercase);
            let kind = match raw_type.as_str() {
                "column" => "column",
                "stacked" => "stacked",
                _ => "line",
            };
            let empty_cells = match find_attr(attrs, "displayEmptyCellsAs") {
                Some("gap") => "gap",
                Some("span") => "span",
                _ => "zero",
            };
            let weight = num_attr(attrs, "lineWeight").unwrap_or(DEFAULT_LINE_WEIGHT_PT);
            let line_width = if weight > 0.0 {
                weight
            } else {
                DEFAULT_LINE_WEIGHT_PT
            } * PX_PER_POINT;
            self.group = SparklineGroupAcc {
                kind: kind.to_string(),
                display_hidden: is_truthy_attr(find_attr(attrs, "displayHidden")),
                empty_cells: empty_cells.to_string(),
                right_to_left: is_truthy_attr(find_attr(attrs, "rightToLeft")),
                line_width,
                manual_min: manual_bound(attrs, "Min"),
                manual_max: manual_bound(attrs, "Max"),
                shared_min: find_attr(attrs, "minAxisType") == Some("group"),
                shared_max: find_attr(attrs, "maxAxisType") == Some("group"),
                flag_negative: is_truthy_attr(find_attr(attrs, "negative")),
                flag_markers: is_truthy_attr(find_attr(attrs, "markers")),
                flag_first: is_truthy_attr(find_attr(attrs, "first")),
                flag_last: is_truthy_attr(find_attr(attrs, "last")),
                flag_high: is_truthy_attr(find_attr(attrs, "high")),
                flag_low: is_truthy_attr(find_attr(attrs, "low")),
                flag_axis: is_truthy_attr(find_attr(attrs, "displayXAxis")),
                colors: HashMap::new(),
                items: Vec::new(),
            };
            self.in_group = !self_closing;
            return;
        }
        if !self.in_group {
            return;
        }
        match ln {
            "colorSeries" | "colorNegative" | "colorMarkers" | "colorFirst" | "colorLast"
            | "colorHigh" | "colorLow" | "colorAxis" => {
                let slots: Vec<String> = if theme_slots.is_empty() {
                    DEFAULT_THEME_SLOTS
                        .iter()
                        .map(|s| (*s).to_string())
                        .collect()
                } else {
                    theme_slots.to_vec()
                };
                if let Some(c) = resolve_color_attrs(attrs, &slots, indexed) {
                    self.group.colors.insert(ln.to_string(), c);
                }
            }
            "sparkline" if !self_closing => {
                self.in_item = true;
                self.cur_f.clear();
                self.cur_sqref.clear();
            }
            "f" if self.in_item && !self_closing => self.part = 1,
            "sqref" if self.in_item && !self_closing => self.part = 2,
            _ => {}
        }
    }

    pub fn handle_text(&mut self, t: &str, entity_budget: &mut usize) {
        if !self.in_item || self.part == 0 {
            return;
        }
        let dec = decode_entities_bounded(t, entity_budget).unwrap_or_else(|_| t.to_string());
        if self.part == 1 {
            self.cur_f.push_str(&dec);
        } else if self.part == 2 {
            self.cur_sqref.push_str(&dec);
        }
    }

    pub fn handle_end(&mut self, ln: &str) {
        if !self.in_group {
            return;
        }
        match ln {
            "f" | "sqref" => self.part = 0,
            "sparkline" if self.in_item => {
                self.in_item = false;
                self.part = 0;
                let f = self.cur_f.trim().to_string();
                let sq = self.cur_sqref.trim().to_string();
                if !f.is_empty() && !sq.is_empty() {
                    self.group.items.push((f, sq));
                }
            }
            "sparklineGroup" => {
                self.in_group = false;
                self.flush_group();
            }
            _ => {}
        }
    }

    fn flush_group(&mut self) {
        let g = std::mem::take(&mut self.group);
        let color = g
            .colors
            .get("colorSeries")
            .cloned()
            .unwrap_or_else(|| "#2563eb".to_string());
        let mut st = Map::new();
        st.insert("color".into(), Value::String(color.clone()));
        let mut opt_color = |flag: bool, tag: &str, key: &str, fallback: &str| {
            if flag {
                let c = g
                    .colors
                    .get(tag)
                    .cloned()
                    .unwrap_or_else(|| fallback.to_string());
                st.insert(key.into(), Value::String(c));
            }
        };
        opt_color(g.flag_negative, "colorNegative", "negativeColor", "#dc2626");
        opt_color(g.flag_markers, "colorMarkers", "markerColor", &color);
        opt_color(g.flag_first, "colorFirst", "firstColor", &color);
        opt_color(g.flag_last, "colorLast", "lastColor", &color);
        opt_color(g.flag_high, "colorHigh", "highColor", &color);
        opt_color(g.flag_low, "colorLow", "lowColor", &color);
        opt_color(g.flag_axis, "colorAxis", "axisColor", "#000000");
        st.insert("emptyCells".into(), Value::String(g.empty_cells));
        st.insert("rightToLeft".into(), Value::Bool(g.right_to_left));
        st.insert("lineWidth".into(), json_num(g.line_width));
        if let Some(v) = g.manual_min {
            st.insert("manualMin".into(), json_num(v));
        }
        if let Some(v) = g.manual_max {
            st.insert("manualMax".into(), json_num(v));
        }
        st.insert("sharedMin".into(), Value::Bool(g.shared_min));
        st.insert("sharedMax".into(), Value::Bool(g.shared_max));
        let style_val = Value::Object(st);

        for (f, sq) in g.items {
            if let Some((_, sr, sc, _, _)) = parse_range_ref(&sq)
                && sr < XLSX_MAX_ROWS
                && sc < XLSX_MAX_COLS
            {
                self.out.push(ParsedSparkline {
                    row: sr,
                    col: sc,
                    kind: g.kind.clone(),
                    source: f,
                    display_hidden: g.display_hidden,
                    style: style_val.clone(),
                });
            }
        }
    }

    pub fn finalize(self) -> Vec<ParsedSparkline> {
        self.out
    }
}

#[must_use]
pub fn json_num(v: f64) -> Value {
    if v.fract() == 0.0 && (-9_007_199_254_740_991.0..=9_007_199_254_740_991.0).contains(&v) {
        #[allow(clippy::cast_possible_truncation)]
        return Value::Number((v as i64).into());
    }
    serde_json::Number::from_f64(v).map_or(Value::Null, Value::Number)
}
