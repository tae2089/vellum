//! Excel 2010+ `<x14:conditionalFormattings>` extension accumulator (#3873, #3875).

use std::collections::HashMap;

use crate::xlsx::cf::{parse_bar_attrs, parse_cfvo};
use crate::xlsx::colors::resolve_color_attrs;
use crate::xlsx::sheet_meta::{is_falsy_attr, is_truthy_attr};
use crate::xlsx::types_extra::{
    XlsxCfBarDetails, XlsxCfDetails, XlsxCfExtendedBar, XlsxCfThreshold, XlsxConditionalRule,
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
    gradient: bool,
    direction: String,
    axis_position: String,
    border: bool,
    same_neg_fill: bool,
    same_neg_border: bool,
    border_color: Option<String>,
    neg_fill_color: Option<String>,
    neg_border_color: Option<String>,
    axis_color: Option<String>,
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

fn opt_flag(attrs: &str, name: &str, default: bool) -> bool {
    match find_attr(attrs, name) {
        None => default,
        Some(v) => {
            if default {
                !is_falsy_attr(Some(v))
            } else {
                is_truthy_attr(Some(v))
            }
        }
    }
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
                    r.gradient = opt_flag(attrs, "gradient", true);
                    r.direction = match find_attr(attrs, "direction") {
                        Some("leftToRight") => "leftToRight".to_string(),
                        Some("rightToLeft") => "rightToLeft".to_string(),
                        _ => "context".to_string(),
                    };
                    r.axis_position = match find_attr(attrs, "axisPosition") {
                        Some("middle" | "midpoint") => "middle".to_string(),
                        Some("none") => "none".to_string(),
                        _ => "automatic".to_string(),
                    };
                    r.border = opt_flag(attrs, "border", false);
                    r.same_neg_fill = opt_flag(attrs, "negativeBarColorSameAsPositive", false);
                    r.same_neg_border =
                        opt_flag(attrs, "negativeBarBorderColorSameAsPositive", true);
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
                if let Some(r) = self.cur_rule.as_mut() {
                    r.border_color = resolve_color_attrs(attrs, theme_slots, indexed_colors);
                }
            }
            "negativeFillColor" => {
                if let Some(r) = self.cur_rule.as_mut() {
                    r.neg_fill_color = resolve_color_attrs(attrs, theme_slots, indexed_colors);
                }
            }
            "negativeBorderColor" => {
                if let Some(r) = self.cur_rule.as_mut() {
                    r.neg_border_color = resolve_color_attrs(attrs, theme_slots, indexed_colors);
                }
            }
            "axisColor" => {
                if let Some(r) = self.cur_rule.as_mut() {
                    r.axis_color = resolve_color_attrs(attrs, theme_slots, indexed_colors);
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
            let base_pos_color = xr
                .id
                .as_deref()
                .and_then(|id| by_id.get(id))
                .and_then(|&idx| rules.get(idx))
                .and_then(|r| r.details.as_ref())
                .and_then(|d| d.colors.first().cloned());
            let positive_color = xr.resolved_colors.first().cloned().or(base_pos_color);
            let border_color = xr
                .border
                .then(|| xr.border_color.clone().or_else(|| positive_color.clone()))
                .flatten();
            let neg_border_color = if xr.border && !xr.same_neg_border {
                xr.neg_border_color.clone()
            } else {
                border_color.clone()
            };
            let ext_bar = XlsxCfExtendedBar {
                gradient: xr.gradient,
                direction: if xr.direction.is_empty() {
                    "context".to_string()
                } else {
                    xr.direction
                },
                axis_position: if xr.axis_position.is_empty() {
                    "automatic".to_string()
                } else {
                    xr.axis_position
                },
                axis_color: xr.axis_color.unwrap_or_else(|| "#000000".to_string()),
                negative_color: (!xr.same_neg_fill).then_some(xr.neg_fill_color).flatten(),
                border_color,
                negative_border_color: neg_border_color,
            };
            let mut bar = xr.bar.unwrap_or_default();
            bar.extended = Some(ext_bar);
            let colors = positive_color.map_or_else(Vec::new, |c| vec![c]);
            if let Some(id) = xr.id.as_deref()
                && let Some(&rule_idx) = by_id.get(id)
            {
                let target = &mut rules[rule_idx];
                let base_hide = target
                    .details
                    .as_ref()
                    .and_then(|d| d.bar.as_ref())
                    .is_some_and(|b| b.hide_value);
                bar.hide_value = bar.hide_value || base_hide;
                target.details = Some(XlsxCfDetails {
                    thresholds: xr.cfvos,
                    colors,
                    bar: Some(bar),
                });
            } else if !xr.sqref.is_empty() {
                rules.push(XlsxConditionalRule {
                    sqref: xr.sqref,
                    rule_type: "dataBar".to_string(),
                    colors: colors.clone(),
                    priority: xr.priority,
                    details: Some(XlsxCfDetails {
                        thresholds: xr.cfvos,
                        colors,
                        bar: Some(bar),
                    }),
                    ..Default::default()
                });
            }
        }
    }
}
