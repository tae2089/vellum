//! Excel 2010+ `<x14:conditionalFormattings>` extension accumulator (#3873).

use std::collections::HashMap;

use crate::xlsx::cf::{parse_bar_attrs, parse_cfvo};
use crate::xlsx::colors::resolve_color_attrs;
use crate::xlsx::types_extra::{
    XlsxCfBarDetails, XlsxCfDetails, XlsxCfThreshold, XlsxConditionalRule,
};
use crate::xml_stream::find_attr;

#[derive(Debug, Default)]
#[allow(clippy::struct_excessive_bools)]
pub struct X14RuleAcc {
    id: Option<String>,
    raw_type: String,
    sqref: String,
    priority: Option<i32>,
    cfvos: Vec<XlsxCfThreshold>,
    resolved_colors: Vec<String>,
    bar: Option<XlsxCfBarDetails>,
    has_data_bar: bool,
    in_cfvo: bool,
    in_formula: bool,
    in_sqref: bool,
    text_buf: String,
}

#[derive(Debug, Default)]
pub struct X14CfState {
    pub active: bool,
    in_cf: bool,
    cur_sqref: String,
    cur_rule: Option<X14RuleAcc>,
    rules: Vec<X14RuleAcc>,
}

impl X14CfState {
    pub fn handle_start(
        &mut self,
        ln: &str,
        attrs: &str,
        self_closing: bool,
        theme_slots: &[String],
        indexed_colors: &[String],
    ) {
        match ln {
            "conditionalFormatting" => {
                self.in_cf = !self_closing;
                self.cur_sqref.clear();
            }
            "cfRule" if self.in_cf => {
                let acc = X14RuleAcc {
                    id: find_attr(attrs, "id").map(|s| s.trim().to_ascii_lowercase()),
                    raw_type: find_attr(attrs, "type").unwrap_or("").to_string(),
                    priority: find_attr(attrs, "priority").and_then(|s| s.parse::<i32>().ok()),
                    ..Default::default()
                };
                if !self_closing {
                    self.cur_rule = Some(acc);
                }
            }
            "sqref" if self.in_cf && !self_closing => {
                if let Some(r) = self.cur_rule.as_mut() {
                    r.in_sqref = true;
                    r.text_buf.clear();
                } else {
                    self.cur_sqref.clear();
                }
            }
            "dataBar" => {
                if let Some(r) = self.cur_rule.as_mut() {
                    r.has_data_bar = true;
                    r.bar = Some(parse_bar_attrs(attrs));
                }
            }
            "cfvo" => {
                if let Some(r) = self.cur_rule.as_mut() {
                    r.cfvos.push(parse_cfvo(attrs));
                    r.in_cfvo = !self_closing;
                }
            }
            "f" if !self_closing => {
                if let Some(r) = self.cur_rule.as_mut()
                    && r.in_cfvo
                {
                    r.in_formula = true;
                    r.text_buf.clear();
                }
            }
            "fillColor" | "color" => {
                if let Some(r) = self.cur_rule.as_mut()
                    && let Some(c) = resolve_color_attrs(attrs, theme_slots, indexed_colors)
                {
                    r.resolved_colors.push(c);
                }
            }
            "borderColor" => {
                if let Some(b) = self.cur_rule.as_mut().and_then(|r| r.bar.as_mut()) {
                    b.border_color = resolve_color_attrs(attrs, theme_slots, indexed_colors);
                }
            }
            "negativeFillColor" => {
                if let Some(b) = self.cur_rule.as_mut().and_then(|r| r.bar.as_mut()) {
                    b.negative_fill = resolve_color_attrs(attrs, theme_slots, indexed_colors);
                }
            }
            "negativeBorderColor" => {
                if let Some(b) = self.cur_rule.as_mut().and_then(|r| r.bar.as_mut()) {
                    b.negative_border = resolve_color_attrs(attrs, theme_slots, indexed_colors);
                }
            }
            "axisColor" => {
                if let Some(b) = self.cur_rule.as_mut().and_then(|r| r.bar.as_mut()) {
                    b.axis_color = resolve_color_attrs(attrs, theme_slots, indexed_colors);
                }
            }
            _ => {}
        }
    }

    pub fn handle_text(&mut self, decoded: &str) {
        if let Some(xr) = self.cur_rule.as_mut() {
            if xr.in_formula || xr.in_sqref {
                xr.text_buf.push_str(decoded);
            }
        } else if self.in_cf {
            self.cur_sqref.push_str(decoded);
        }
    }

    pub fn handle_end(&mut self, ln: &str) {
        match ln {
            "conditionalFormattings" => self.active = false,
            "conditionalFormatting" => {
                let sqref = self.cur_sqref.trim().to_string();
                for r in self.rules.iter_mut().rev() {
                    if r.sqref.is_empty() {
                        r.sqref.clone_from(&sqref);
                    } else {
                        break;
                    }
                }
                self.in_cf = false;
            }
            "cfRule" => {
                if let Some(xr) = self.cur_rule.take() {
                    self.rules.push(xr);
                }
            }
            "cfvo" => {
                if let Some(xr) = self.cur_rule.as_mut() {
                    xr.in_cfvo = false;
                }
            }
            "f" => {
                if let Some(xr) = self.cur_rule.as_mut()
                    && xr.in_formula
                {
                    xr.in_formula = false;
                    if let Some(last) = xr.cfvos.last_mut() {
                        last.value = xr.text_buf.trim().to_string();
                    }
                }
            }
            "sqref" => {
                if let Some(xr) = self.cur_rule.as_mut()
                    && xr.in_sqref
                {
                    xr.in_sqref = false;
                    xr.sqref = xr.text_buf.trim().to_string();
                }
            }
            _ => {}
        }
    }

    pub fn merge_into(self, rules: &mut Vec<XlsxConditionalRule>, rule_ext_ids: &[Option<String>]) {
        if self.rules.is_empty() {
            return;
        }
        let mut by_id: HashMap<&str, usize> = HashMap::new();
        for (idx, ext_id) in rule_ext_ids.iter().enumerate() {
            if let Some(id) = ext_id.as_deref() {
                by_id.insert(id, idx);
            }
        }
        for xr in self.rules {
            if !xr.has_data_bar && xr.raw_type != "dataBar" {
                continue;
            }
            let bar_details = XlsxCfDetails {
                thresholds: xr.cfvos,
                colors: xr.resolved_colors,
                bar: xr.bar,
                extended: Some(true),
            };
            if let Some(id) = xr.id.as_deref()
                && let Some(&rule_idx) = by_id.get(id)
            {
                let target = &mut rules[rule_idx];
                if let Some(existing) = target.details.as_mut() {
                    if !bar_details.thresholds.is_empty() {
                        existing.thresholds = bar_details.thresholds;
                    }
                    if !bar_details.colors.is_empty() {
                        existing.colors = bar_details.colors;
                    }
                    if let Some(xb) = bar_details.bar {
                        existing.bar = Some(xb);
                    }
                    existing.extended = Some(true);
                } else {
                    target.details = Some(bar_details);
                }
            } else if !xr.sqref.is_empty() {
                let colors = bar_details.colors.clone();
                rules.push(XlsxConditionalRule {
                    sqref: xr.sqref,
                    rule_type: "dataBar".to_string(),
                    colors,
                    priority: xr.priority,
                    details: Some(bar_details),
                    ..Default::default()
                });
            }
        }
    }
}
