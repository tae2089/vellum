//! Single-pass conditional formatting accumulator (`<conditionalFormatting>`) (#3873).

use crate::xlsx::cf_x14::X14CfState;
use crate::xlsx::colors::resolve_color_attrs;
use crate::xlsx::types_extra::{
    XlsxCfBarDetails, XlsxCfDetails, XlsxCfThreshold, XlsxConditionalRule,
};
use crate::xml_stream::{decode_entities_bounded, find_attr};

#[derive(Debug, Default)]
#[allow(clippy::struct_excessive_bools)]
struct CfRuleAcc {
    sqref: String,
    raw_type: String,
    operator: Option<String>,
    dxf_id: Option<usize>,
    priority: Option<i32>,
    stop_if_true: bool,
    ext_id: Option<String>,
    raw_rgb_colors: Vec<String>,
    resolved_colors: Vec<String>,
    cfvos: Vec<XlsxCfThreshold>,
    formulas: Vec<String>,
    has_color_scale: bool,
    has_data_bar: bool,
    bar: Option<XlsxCfBarDetails>,
    in_formula: bool,
    in_ext_id: bool,
    in_cfvo: bool,
    formula_buf: String,
    ext_id_buf: String,
}

#[derive(Debug, Default)]
pub struct CfState {
    in_cf: bool,
    cur_sqref: String,
    cur_rule: Option<CfRuleAcc>,
    pub rules: Vec<XlsxConditionalRule>,
    rule_ext_ids: Vec<Option<String>>,
    x14: X14CfState,
}

fn is_truthy(val: Option<&str>) -> bool {
    matches!(
        val.map(str::trim).map(str::to_ascii_lowercase).as_deref(),
        Some("1" | "true")
    )
}

fn is_falsy(val: Option<&str>) -> bool {
    matches!(
        val.map(str::trim).map(str::to_ascii_lowercase).as_deref(),
        Some("0" | "false")
    )
}

pub(crate) fn parse_bar_attrs(attrs: &str) -> XlsxCfBarDetails {
    let min_length = find_attr(attrs, "minLength")
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite())
        .map_or(10.0, |v| v.clamp(0.0, 100.0));
    let max_length = find_attr(attrs, "maxLength")
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite())
        .map_or(90.0, |v| v.clamp(0.0, 100.0));
    let hide_value = is_falsy(find_attr(attrs, "showValue"));
    let solid = is_falsy(find_attr(attrs, "gradient")).then_some(true);
    let axis_position = match find_attr(attrs, "axisPosition")
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("midpoint") => Some("midpoint".to_string()),
        Some("none") => Some("none".to_string()),
        _ => None,
    };
    let direction = match find_attr(attrs, "direction")
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("righttoleft") => Some("rightToLeft".to_string()),
        _ => None,
    };
    XlsxCfBarDetails {
        min_length,
        max_length,
        hide_value,
        solid,
        axis_position,
        direction,
        ..Default::default()
    }
}

fn parse_raw_rgb(attrs: &str) -> Option<String> {
    let raw = find_attr(attrs, "rgb")?.trim();
    if (raw.len() == 6 || raw.len() == 8) && raw.bytes().all(|b| b.is_ascii_hexdigit()) {
        Some(format!("#{}", &raw[raw.len() - 6..]))
    } else {
        None
    }
}

pub(crate) fn parse_cfvo(attrs: &str) -> XlsxCfThreshold {
    let kind = find_attr(attrs, "type").unwrap_or("").to_ascii_lowercase();
    let value = find_attr(attrs, "val").unwrap_or("").to_string();
    let gte = is_falsy(find_attr(attrs, "gte")).then_some(false);
    XlsxCfThreshold { kind, value, gte }
}

impl CfState {
    #[must_use]
    pub fn is_active(&self) -> bool {
        self.in_cf || self.x14.active
    }

    pub fn handle_start(
        &mut self,
        full_name: &str,
        ln: &str,
        attrs: &str,
        self_closing: bool,
        theme_slots: &[String],
        indexed_colors: &[String],
    ) {
        if ln == "conditionalFormattings" {
            self.x14.active = !self_closing;
            return;
        }
        if self.x14.active {
            self.x14
                .handle_start(ln, attrs, self_closing, theme_slots, indexed_colors);
            return;
        }
        if ln == "conditionalFormatting" && !full_name.starts_with("x14:") {
            self.in_cf = !self_closing;
            self.cur_sqref = find_attr(attrs, "sqref").unwrap_or("").to_string();
            return;
        }
        if !self.in_cf {
            return;
        }
        if ln == "cfRule" {
            let acc = CfRuleAcc {
                sqref: self.cur_sqref.clone(),
                raw_type: find_attr(attrs, "type").unwrap_or("").to_string(),
                operator: find_attr(attrs, "operator").map(str::to_string),
                dxf_id: find_attr(attrs, "dxfId").and_then(|s| s.parse::<usize>().ok()),
                priority: find_attr(attrs, "priority").and_then(|s| s.parse::<i32>().ok()),
                stop_if_true: is_truthy(find_attr(attrs, "stopIfTrue")),
                ..Default::default()
            };
            if self_closing {
                self.commit_rule(acc);
            } else {
                self.cur_rule = Some(acc);
            }
            return;
        }
        let Some(rule) = self.cur_rule.as_mut() else {
            return;
        };
        match ln {
            "colorScale" => rule.has_color_scale = true,
            "dataBar" => {
                rule.has_data_bar = true;
                rule.bar = Some(parse_bar_attrs(attrs));
            }
            "cfvo" => {
                rule.cfvos.push(parse_cfvo(attrs));
                rule.in_cfvo = !self_closing;
            }
            "color" => {
                if let Some(raw) = parse_raw_rgb(attrs) {
                    rule.raw_rgb_colors.push(raw);
                }
                if let Some(c) = resolve_color_attrs(attrs, theme_slots, indexed_colors) {
                    rule.resolved_colors.push(c);
                }
            }
            "formula" if !self_closing => {
                rule.in_formula = true;
                rule.formula_buf.clear();
            }
            "id" if !self_closing => {
                rule.in_ext_id = true;
                rule.ext_id_buf.clear();
            }
            _ => {}
        }
    }

    pub fn handle_text(&mut self, raw: &str, entity_budget: &mut usize) {
        let decoded =
            decode_entities_bounded(raw, entity_budget).unwrap_or_else(|_| raw.to_string());
        if self.x14.active {
            self.x14.handle_text(&decoded);
        } else if let Some(rule) = self.cur_rule.as_mut() {
            if rule.in_formula {
                rule.formula_buf.push_str(&decoded);
            } else if rule.in_ext_id {
                rule.ext_id_buf.push_str(&decoded);
            }
        }
    }

    pub fn handle_end(&mut self, ln: &str) {
        if self.x14.active {
            self.x14.handle_end(ln);
            return;
        }
        if !self.in_cf {
            return;
        }
        match ln {
            "conditionalFormatting" => self.in_cf = false,
            "cfRule" => {
                if let Some(acc) = self.cur_rule.take() {
                    self.commit_rule(acc);
                }
            }
            "cfvo" => {
                if let Some(r) = self.cur_rule.as_mut() {
                    r.in_cfvo = false;
                }
            }
            "formula" => {
                if let Some(r) = self.cur_rule.as_mut()
                    && r.in_formula
                {
                    r.in_formula = false;
                    r.formulas.push(r.formula_buf.trim().to_string());
                }
            }
            "id" => {
                if let Some(r) = self.cur_rule.as_mut()
                    && r.in_ext_id
                {
                    r.in_ext_id = false;
                    let id = r.ext_id_buf.trim().to_ascii_lowercase();
                    if !id.is_empty() {
                        r.ext_id = Some(id);
                    }
                }
            }
            _ => {}
        }
    }

    fn commit_rule(&mut self, acc: CfRuleAcc) {
        let (min_value, max_value) = cfvo_numeric_bounds(&acc.cfvos);
        let is_cs = acc.raw_type == "colorScale" || acc.has_color_scale;
        let is_db = acc.raw_type == "dataBar" || acc.has_data_bar;

        let rule = if is_cs {
            let details = (!acc.cfvos.is_empty() || !acc.resolved_colors.is_empty()).then_some(
                XlsxCfDetails {
                    thresholds: acc.cfvos,
                    colors: acc.resolved_colors,
                    bar: None,
                    extended: None,
                },
            );
            XlsxConditionalRule {
                sqref: acc.sqref,
                rule_type: "colorScale".to_string(),
                colors: acc.raw_rgb_colors,
                min_value,
                max_value,
                dxf_id: acc.dxf_id,
                priority: acc.priority,
                stop_if_true: acc.stop_if_true.then_some(true),
                details,
                ..Default::default()
            }
        } else if is_db {
            XlsxConditionalRule {
                sqref: acc.sqref,
                rule_type: "dataBar".to_string(),
                colors: acc.raw_rgb_colors,
                min_value,
                max_value,
                dxf_id: acc.dxf_id,
                priority: acc.priority,
                stop_if_true: acc.stop_if_true.then_some(true),
                details: Some(XlsxCfDetails {
                    thresholds: acc.cfvos,
                    colors: acc.resolved_colors,
                    bar: acc.bar,
                    extended: None,
                }),
                ..Default::default()
            }
        } else if acc.raw_type == "cellIs" || acc.raw_type == "expression" {
            XlsxConditionalRule {
                sqref: acc.sqref,
                rule_type: acc.raw_type.clone(),
                colors: acc.raw_rgb_colors,
                operator: acc.operator,
                formulas: (!acc.formulas.is_empty()).then_some(acc.formulas),
                dxf_id: acc.dxf_id,
                raw_type: Some(acc.raw_type),
                priority: acc.priority,
                stop_if_true: acc.stop_if_true.then_some(true),
                ..Default::default()
            }
        } else {
            let raw = if acc.raw_type.is_empty() {
                "unknown".to_string()
            } else {
                acc.raw_type
            };
            XlsxConditionalRule {
                sqref: acc.sqref,
                rule_type: "unsupported".to_string(),
                colors: acc.raw_rgb_colors,
                dxf_id: acc.dxf_id,
                raw_type: Some(raw),
                priority: acc.priority,
                stop_if_true: acc.stop_if_true.then_some(true),
                ..Default::default()
            }
        };

        self.rules.push(rule);
        self.rule_ext_ids.push(acc.ext_id);
    }

    pub fn finalize(mut self) -> Vec<XlsxConditionalRule> {
        self.x14.merge_into(&mut self.rules, &self.rule_ext_ids);
        self.rules
    }
}

fn cfvo_numeric_bounds(cfvos: &[XlsxCfThreshold]) -> (Option<f64>, Option<f64>) {
    if cfvos.len() < 2 {
        return (None, None);
    }
    let parse = |t: &XlsxCfThreshold| -> Option<f64> {
        (t.kind == "num")
            .then(|| t.value.parse::<f64>().ok().filter(|v| v.is_finite()))
            .flatten()
    };
    (parse(&cfvos[0]), cfvos.last().and_then(parse))
}
