//! OOXML chart XML parser (`xl/charts/chart*.xml`) for XLSX drawings (#3874).

use serde_json::{Map, Value};

use crate::xlsx::chart_series::{
    ChartBudget, OOXML_CHART_MAX_POINT_INDEX, SeriesAcc, limit_err, materialize_nums,
    materialize_strings, series_to_json,
};
use crate::xlsx::colors::normalize_argb;
use crate::xml_stream::{
    XmlStreamTokenizer, XmlToken, decode_entities_bounded, find_attr, local_name,
};

fn map_plot_tag(tag: &str) -> Option<(&'static str, Option<&'static str>)> {
    match tag {
        "barChart" | "bar3DChart" => Some(("bar", None)),
        "lineChart" | "line3DChart" => Some(("line", None)),
        "areaChart" | "area3DChart" => Some(("area", None)),
        "pieChart" | "pie3DChart" => Some(("pie", None)),
        "doughnutChart" => Some(("doughnut", None)),
        "scatterChart" => Some(("scatter", None)),
        "radarChart" => Some(("radar", None)),
        "bubbleChart" => Some(("bubble", None)),
        "stockChart" => Some(("stock", None)),
        "surfaceChart" | "surface3DChart" => Some(("unsupported", Some("surface"))),
        _ => None,
    }
}

fn scheme_slot_index(val: &str) -> Option<usize> {
    match val {
        "lt1" | "bg1" => Some(0),
        "dk1" | "tx1" => Some(1),
        "lt2" | "bg2" => Some(2),
        "dk2" | "tx2" => Some(3),
        "accent1" => Some(4),
        "accent2" => Some(5),
        "accent3" => Some(6),
        "accent4" => Some(7),
        "accent5" => Some(8),
        "accent6" => Some(9),
        "hlink" => Some(10),
        "folHlink" => Some(11),
        _ => None,
    }
}

/// Parses an OOXML `<c:chartSpace>` XML document into a JSON `OoxmlChart` object.
#[allow(clippy::too_many_lines)]
pub fn parse_ooxml_chart_xml(xml: &str, theme_slots: &[String]) -> Value {
    let mut budget = ChartBudget {
        series: 0,
        total_points: 0,
    };
    let mut title = String::new();
    let mut in_chart_title = false;
    let mut in_title_text = false;
    let mut show_legend = false;
    let mut legend_pos: Option<String> = None;
    let mut in_legend = false;
    let mut style_id: Option<u32> = None;
    let mut plot_type: Option<(&'static str, Option<&'static str>)> = None;
    let mut plot_count = 0usize;
    let mut omitted_plots: Vec<String> = Vec::new();
    let mut omitted_features: Vec<String> = Vec::new();
    let mut user_shapes_rid: Option<String> = None;
    let mut cur_plot_type: Option<&'static str> = None;
    let mut bar_dir: Option<String> = None;
    let mut grouping: Option<String> = None;
    let mut series_list: Vec<SeriesAcc> = Vec::new();
    let mut cur_ser: Option<SeriesAcc> = None;
    let mut in_plot_area = false;
    let mut entity_budget = 0usize;

    let Ok(mut tok) = XmlStreamTokenizer::new(xml) else {
        let mut m = Map::new();
        m.insert("type".into(), Value::String("unsupported".into()));
        m.insert("unsupportedType".into(), Value::String("unknown".into()));
        m.insert("series".into(), Value::Array(Vec::new()));
        return Value::Object(m);
    };

    while let Ok(Some(token)) = tok.next_token() {
        match token {
            XmlToken::StartElement {
                name,
                attrs_raw: attrs,
                self_closing,
            } => {
                let ln = local_name(name);
                if let Some(ser) = cur_ser.as_mut() {
                    match ln {
                        "idx" if ser.sec == 0 => {
                            if let Some(v) =
                                find_attr(attrs, "val").and_then(|s| s.parse::<usize>().ok())
                            {
                                ser.index = v;
                                ser.has_idx = true;
                            }
                        }
                        "order" if ser.sec == 0 => {
                            if let Some(v) =
                                find_attr(attrs, "val").and_then(|s| s.parse::<usize>().ok())
                            {
                                ser.order = v;
                                ser.has_order = true;
                            }
                        }
                        "tx" if !self_closing => ser.sec = 1,
                        "cat" if !self_closing => ser.sec = 2,
                        "val" | "yVal" if !self_closing => ser.sec = 3,
                        "xVal" if !self_closing => ser.sec = 4,
                        "spPr" if !self_closing && ser.sec == 0 => ser.sec = 5,
                        "dLbls" if !self_closing && ser.sec == 0 => ser.sec = 6,
                        "showVal" if ser.sec == 6 => {
                            let v = find_attr(attrs, "val").unwrap_or("1");
                            ser.show_val = v == "1" || v.eq_ignore_ascii_case("true");
                        }
                        "noFill" if ser.sec == 5 => ser.no_fill = true,
                        "srgbClr" if ser.sec == 5 && ser.color.is_none() => {
                            ser.color = normalize_argb(find_attr(attrs, "val"));
                        }
                        "schemeClr" if ser.sec == 5 && ser.color.is_none() => {
                            ser.color = find_attr(attrs, "val")
                                .and_then(scheme_slot_index)
                                .and_then(|i| theme_slots.get(i))
                                .cloned();
                        }
                        "formatCode" if (ser.sec == 2 || ser.sec == 3) && !self_closing => {
                            ser.in_fmt = true;
                            ser.buf.clear();
                        }
                        "pt" if (ser.sec == 2 || ser.sec == 3 || ser.sec == 4) && !self_closing => {
                            let fallback = match ser.sec {
                                2 => ser.pts_str.len(),
                                3 => ser.pts_num.len(),
                                _ => ser.pts_x.len(),
                            };
                            let idx = match find_attr(attrs, "idx") {
                                Some(raw) => match raw.parse::<usize>() {
                                    Ok(v) if v < OOXML_CHART_MAX_POINT_INDEX => v,
                                    _ => {
                                        return limit_err(
                                            &title,
                                            format!(
                                                "Chart data point index {raw} exceeds limit (0..{}).",
                                                OOXML_CHART_MAX_POINT_INDEX - 1
                                            ),
                                        );
                                    }
                                },
                                None => fallback,
                            };
                            ser.in_pt = true;
                            ser.pt_idx = idx;
                        }
                        "v" if !self_closing && (ser.sec == 1 || ser.in_pt) => {
                            ser.in_v = true;
                            ser.buf.clear();
                        }
                        _ => {}
                    }
                    continue;
                }

                match ln {
                    "style" if !in_plot_area => {
                        if let Some(v) = find_attr(attrs, "val").and_then(|s| s.parse::<u32>().ok())
                        {
                            style_id = Some(v);
                        }
                    }
                    "title" if !in_plot_area && !self_closing => in_chart_title = true,
                    "t" | "v" if in_chart_title && !self_closing => in_title_text = true,
                    "legend" => {
                        show_legend = true;
                        in_legend = !self_closing;
                    }
                    "legendPos" if in_legend => {
                        legend_pos = find_attr(attrs, "val").map(ToString::to_string);
                    }
                    "userShapes" => {
                        if let Some(id) =
                            find_attr(attrs, "r:id").or_else(|| find_attr(attrs, "id"))
                        {
                            user_shapes_rid = Some(id.to_string());
                        }
                        if !omitted_features.iter().any(|s| s == "user shapes") {
                            omitted_features.push("user shapes".to_string());
                        }
                    }
                    "plotArea" if !self_closing => in_plot_area = true,
                    tag if in_plot_area && map_plot_tag(tag).is_some() => {
                        if let Some((pt, unsup)) = map_plot_tag(tag) {
                            let supported_cartesian =
                                matches!(pt, "bar" | "line" | "area" | "scatter");
                            if plot_type.is_some() && !supported_cartesian {
                                if !omitted_plots.iter().any(|p| p == tag) {
                                    omitted_plots.push(tag.to_string());
                                }
                            } else {
                                plot_count += 1;
                                cur_plot_type = Some(pt);
                                if plot_type.is_none() || plot_type.map(|p| p.0) == Some("scatter")
                                {
                                    plot_type = Some((pt, unsup));
                                }
                            }
                        }
                    }
                    "barDir" if cur_plot_type == Some("bar") => {
                        bar_dir = find_attr(attrs, "val").map(ToString::to_string);
                    }
                    "grouping" if cur_plot_type.is_some() => {
                        grouping = find_attr(attrs, "val").map(ToString::to_string);
                    }
                    "ser" if cur_plot_type.is_some() && !self_closing => {
                        if let Err(msg) = budget.add_series() {
                            return limit_err(&title, msg);
                        }
                        let stype = cur_plot_type.unwrap_or("bar");
                        let fallback_idx = series_list.len();
                        cur_ser = Some(SeriesAcc {
                            index: fallback_idx,
                            order: fallback_idx,
                            series_type: stype,
                            ..Default::default()
                        });
                    }
                    _ => {}
                }
            }
            XmlToken::Text(t) => {
                if let Some(ser) = cur_ser.as_mut() {
                    if ser.in_v || ser.in_fmt {
                        let dec = decode_entities_bounded(t, &mut entity_budget)
                            .unwrap_or_else(|_| t.to_string());
                        ser.buf.push_str(&dec);
                    }
                } else if in_title_text {
                    let dec = decode_entities_bounded(t, &mut entity_budget)
                        .unwrap_or_else(|_| t.to_string());
                    title.push_str(&dec);
                }
            }
            XmlToken::CData(t) => {
                if let Some(ser) = cur_ser.as_mut() {
                    if ser.in_v || ser.in_fmt {
                        ser.buf.push_str(t);
                    }
                } else if in_title_text {
                    title.push_str(t);
                }
            }
            XmlToken::EndElement { name } => {
                let ln = local_name(name);
                if let Some(ser) = cur_ser.as_mut() {
                    match ln {
                        "ser" => {
                            if let Some(mut done) = cur_ser.take() {
                                match materialize_strings(&done.pts_str, &mut budget) {
                                    Ok(c) => done.categories = c,
                                    Err(msg) => return limit_err(&title, msg),
                                }
                                match materialize_nums(&done.pts_num, &mut budget) {
                                    Ok(v) => done.values = v,
                                    Err(msg) => return limit_err(&title, msg),
                                }
                                match materialize_nums(&done.pts_x, &mut budget) {
                                    Ok(x) => done.x_values = x,
                                    Err(msg) => return limit_err(&title, msg),
                                }
                                series_list.push(done);
                            }
                        }
                        "tx" | "cat" | "val" | "yVal" | "xVal" | "spPr" | "dLbls" => {
                            ser.sec = 0;
                            ser.in_pt = false;
                            ser.in_v = false;
                            ser.in_fmt = false;
                        }
                        "pt" => ser.in_pt = false,
                        "formatCode" if ser.in_fmt => {
                            ser.in_fmt = false;
                            let code = ser.buf.trim().to_string();
                            if !code.is_empty() && !code.eq_ignore_ascii_case("general") {
                                if ser.sec == 3 {
                                    ser.val_fmt = Some(code);
                                } else if ser.sec == 2 {
                                    ser.cat_fmt = Some(code);
                                }
                            }
                        }
                        "v" if ser.in_v => {
                            ser.in_v = false;
                            let s = ser.buf.trim().to_string();
                            match ser.sec {
                                1 if ser.name.is_empty() => ser.name = s,
                                2 => ser.pts_str.push((ser.pt_idx, s)),
                                3 => {
                                    let n = s.parse::<f64>().unwrap_or(f64::NAN);
                                    ser.pts_num.push((ser.pt_idx, n));
                                }
                                4 => {
                                    let n = s.parse::<f64>().unwrap_or(f64::NAN);
                                    ser.pts_x.push((ser.pt_idx, n));
                                }
                                _ => {}
                            }
                        }
                        _ => {}
                    }
                    continue;
                }
                match ln {
                    "title" => {
                        in_chart_title = false;
                        in_title_text = false;
                    }
                    "t" | "v" => in_title_text = false,
                    "legend" => in_legend = false,
                    "plotArea" => {
                        in_plot_area = false;
                        cur_plot_type = None;
                    }
                    tag if map_plot_tag(tag).is_some() => cur_plot_type = None,
                    _ => {}
                }
            }
        }
    }

    let Some((pt, unsup)) = plot_type else {
        let mut m = Map::new();
        m.insert("type".into(), Value::String("unsupported".into()));
        m.insert("unsupportedType".into(), Value::String("unknown".into()));
        if !title.trim().is_empty() {
            m.insert("title".into(), Value::String(title.trim().to_string()));
        }
        m.insert("series".into(), Value::Array(Vec::new()));
        return Value::Object(m);
    };

    series_list.sort_by_key(|s| (s.order, s.index));
    let is_combo = plot_count > 1;
    let series_json: Vec<Value> = series_list
        .into_iter()
        .map(|s| series_to_json(s, is_combo))
        .collect();

    let mut out = Map::new();
    out.insert("type".into(), Value::String(pt.into()));
    if let Some(u) = unsup {
        out.insert("unsupportedType".into(), Value::String(u.into()));
    }
    if let Some(bd) = bar_dir {
        out.insert("barDir".into(), Value::String(bd));
    }
    if let Some(gr) = grouping {
        out.insert("grouping".into(), Value::String(gr));
    }
    out.insert("showLegend".into(), Value::Bool(show_legend));
    if let Some(lp) = legend_pos {
        out.insert("legendPosition".into(), Value::String(lp));
    }
    if let Some(sid) = style_id {
        out.insert("styleId".into(), Value::Number(sid.into()));
    }
    if !title.trim().is_empty() {
        out.insert("title".into(), Value::String(title.trim().to_string()));
    }
    if !omitted_plots.is_empty() {
        out.insert(
            "omittedPlots".into(),
            Value::Array(omitted_plots.into_iter().map(Value::String).collect()),
        );
    }
    if !omitted_features.is_empty() {
        out.insert(
            "omittedFeatures".into(),
            Value::Array(omitted_features.into_iter().map(Value::String).collect()),
        );
    }
    if let Some(rid) = user_shapes_rid {
        out.insert("_userShapesRid".into(), Value::String(rid));
    }
    out.insert("series".into(), Value::Array(series_json));
    Value::Object(out)
}
