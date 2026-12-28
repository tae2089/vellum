//! OOXML chart series accumulator, budget enforcement, and JSON projection (#3874).

use serde_json::{Map, Value};

use crate::xlsx::drawing_shape::json_f64;

pub const OOXML_CHART_MAX_SERIES: usize = 64;
pub const OOXML_CHART_MAX_POINTS: usize = 10_000;
pub const OOXML_CHART_MAX_POINT_INDEX: usize = 10_000;
pub const OOXML_CHART_MAX_TOTAL_POINTS: usize = 50_000;

#[derive(Debug)]
pub struct ChartBudget {
    pub series: usize,
    pub total_points: usize,
}

impl ChartBudget {
    pub fn add_series(&mut self) -> Result<(), String> {
        self.series += 1;
        if self.series > OOXML_CHART_MAX_SERIES {
            return Err(format!(
                "Chart series count {} exceeds limit ({OOXML_CHART_MAX_SERIES}).",
                self.series
            ));
        }
        Ok(())
    }

    pub fn add_points(&mut self, count: usize) -> Result<(), String> {
        if count > OOXML_CHART_MAX_POINTS {
            return Err(format!(
                "Chart series point count {count} exceeds limit ({OOXML_CHART_MAX_POINTS})."
            ));
        }
        self.total_points += count;
        if self.total_points > OOXML_CHART_MAX_TOTAL_POINTS {
            return Err(format!(
                "Chart total point count exceeds limit ({OOXML_CHART_MAX_TOTAL_POINTS})."
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Default)]
#[allow(clippy::struct_excessive_bools)]
pub struct SeriesAcc {
    pub index: usize,
    pub order: usize,
    pub has_idx: bool,
    pub has_order: bool,
    pub name: String,
    pub categories: Vec<String>,
    pub values: Vec<f64>,
    pub x_values: Vec<f64>,
    pub color: Option<String>,
    pub no_fill: bool,
    pub show_val: bool,
    pub val_fmt: Option<String>,
    pub cat_fmt: Option<String>,
    pub series_type: &'static str,
    pub sec: u8,
    pub in_pt: bool,
    pub pt_idx: usize,
    pub in_v: bool,
    pub in_fmt: bool,
    pub buf: String,
    pub pts_str: Vec<(usize, String)>,
    pub pts_num: Vec<(usize, f64)>,
    pub pts_x: Vec<(usize, f64)>,
}

pub fn materialize_strings(
    pts: &[(usize, String)],
    budget: &mut ChartBudget,
) -> Result<Vec<String>, String> {
    if pts.is_empty() {
        return Ok(Vec::new());
    }
    budget.add_points(pts.len())?;
    let mut max_idx = 0usize;
    for &(idx, _) in pts {
        if idx >= OOXML_CHART_MAX_POINT_INDEX {
            return Err(format!(
                "Chart data point index {idx} exceeds limit (0..{}).",
                OOXML_CHART_MAX_POINT_INDEX - 1
            ));
        }
        max_idx = max_idx.max(idx);
    }
    let mut out = vec![String::new(); max_idx + 1];
    for (idx, val) in pts {
        out[*idx].clone_from(val);
    }
    Ok(out)
}

pub fn materialize_nums(
    pts: &[(usize, f64)],
    budget: &mut ChartBudget,
) -> Result<Vec<f64>, String> {
    if pts.is_empty() {
        return Ok(Vec::new());
    }
    budget.add_points(pts.len())?;
    let mut max_idx = 0usize;
    for &(idx, _) in pts {
        if idx >= OOXML_CHART_MAX_POINT_INDEX {
            return Err(format!(
                "Chart data point index {idx} exceeds limit (0..{}).",
                OOXML_CHART_MAX_POINT_INDEX - 1
            ));
        }
        max_idx = max_idx.max(idx);
    }
    let mut out = vec![f64::NAN; max_idx + 1];
    for &(idx, val) in pts {
        out[idx] = val;
    }
    Ok(out)
}

fn num_vec_to_json(vals: &[f64]) -> Value {
    Value::Array(
        vals.iter()
            .map(|&v| {
                if v.is_finite() {
                    json_f64(v)
                } else {
                    Value::String("__NaN__".into())
                }
            })
            .collect(),
    )
}

pub fn series_to_json(s: SeriesAcc, is_combo: bool) -> Value {
    let mut sm = Map::new();
    sm.insert("name".into(), Value::String(s.name));
    sm.insert("index".into(), Value::Number(s.index.into()));
    sm.insert("order".into(), Value::Number(s.order.into()));
    sm.insert(
        "categories".into(),
        Value::Array(s.categories.into_iter().map(Value::String).collect()),
    );
    sm.insert("values".into(), num_vec_to_json(&s.values));
    if is_combo {
        sm.insert("seriesType".into(), Value::String(s.series_type.into()));
    }
    if !s.x_values.is_empty() {
        sm.insert("xValues".into(), num_vec_to_json(&s.x_values));
    }
    if let Some(c) = s.color {
        sm.insert("color".into(), Value::String(c));
    }
    if s.no_fill {
        sm.insert("noFill".into(), Value::Bool(true));
    }
    if s.show_val {
        sm.insert("showVal".into(), Value::Bool(true));
    }
    if let Some(f) = s.val_fmt {
        sm.insert("valueFormatCode".into(), Value::String(f));
    }
    if let Some(f) = s.cat_fmt {
        sm.insert("categoryFormatCode".into(), Value::String(f));
    }
    Value::Object(sm)
}

pub fn limit_err(title: &str, msg: String) -> Value {
    let mut m = Map::new();
    m.insert("type".into(), Value::String("unsupported".into()));
    m.insert(
        "unsupportedType".into(),
        Value::String("limitExceeded".into()),
    );
    if !title.trim().is_empty() {
        m.insert("title".into(), Value::String(title.trim().to_string()));
    }
    m.insert("series".into(), Value::Array(Vec::new()));
    m.insert("warnings".into(), Value::Array(vec![Value::String(msg)]));
    Value::Object(m)
}
