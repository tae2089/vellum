//! XLSX drawing picture style & shape/textbox helpers (#3874).

use std::collections::HashMap;

use serde_json::{Map, Value};

use crate::xlsx::colors::normalize_argb;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::is_safe_external_url;
use crate::xlsx::shape_bullets::ShapeBulletReader;
use crate::xlsx::sheet_meta::is_truthy_attr;
use crate::xlsx::zip::ZipEntryMeta;
use crate::xml_stream::{
    XmlStreamTokenizer, XmlToken, decode_entities_bounded, find_attr, local_name,
};

const EMU_PER_PX: f64 = 9525.0;

#[must_use]
pub fn json_f64(v: f64) -> Value {
    if v.fract() == 0.0 && v.abs() <= 9_007_199_254_740_991.0 {
        #[allow(clippy::cast_possible_truncation)]
        return Value::Number((v as i64).into());
    }
    serde_json::Number::from_f64(v).map_or(Value::Null, Value::Number)
}

#[derive(Debug, Default)]
#[allow(clippy::struct_excessive_bools)]
struct PicStyleAcc {
    rot: Option<f64>,
    flip_h: bool,
    flip_v: bool,
    crop: Option<Value>,
    gray: bool,
    opacity: Option<f64>,
    in_sp_pr: bool,
    in_ln: bool,
    has_ln: bool,
    ln_no_fill: bool,
    ln_width: f64,
    ln_color: Option<String>,
    href: Option<String>,
}

/// Parses `PictureStyle` from a `<pic>` XML fragment.
#[allow(clippy::implicit_hasher, clippy::too_many_lines)]
pub fn parse_picture_style(pic_xml: &str, draw_rels: &HashMap<String, String>) -> Value {
    let mut acc = PicStyleAcc {
        ln_width: 1.0,
        ..Default::default()
    };
    let Ok(mut tok) = XmlStreamTokenizer::new(pic_xml) else {
        let mut m = Map::new();
        m.insert("gray".into(), Value::Bool(false));
        return Value::Object(m);
    };
    while let Ok(Some(token)) = tok.next_token() {
        match token {
            XmlToken::StartElement {
                name,
                attrs_raw: attrs,
                self_closing,
            } => match local_name(name) {
                "spPr" if !self_closing => acc.in_sp_pr = true,
                "xfrm" if acc.in_sp_pr => {
                    if let Some(r) = find_attr(attrs, "rot").and_then(|s| s.parse::<f64>().ok())
                        && r.is_finite()
                        && r != 0.0
                    {
                        acc.rot = Some(r / 60_000.0);
                    }
                    acc.flip_h = is_truthy_attr(find_attr(attrs, "flipH"));
                    acc.flip_v = is_truthy_attr(find_attr(attrs, "flipV"));
                }
                "srcRect" => {
                    let mut crop = Map::new();
                    for k in ["l", "t", "r", "b"] {
                        if let Some(v) = find_attr(attrs, k).and_then(|s| s.parse::<f64>().ok())
                            && v.is_finite()
                            && v > 0.0
                        {
                            crop.insert(k.into(), json_f64(v / 100_000.0));
                        }
                    }
                    if !crop.is_empty() {
                        acc.crop = Some(Value::Object(crop));
                    }
                }
                "grayscl" => acc.gray = true,
                "alphaModFix" => {
                    if let Some(amt) = find_attr(attrs, "amt").and_then(|s| s.parse::<f64>().ok()) {
                        let op = amt / 100_000.0;
                        if op.is_finite() && op < 1.0 {
                            acc.opacity = Some(op.max(0.0));
                        }
                    }
                }
                "ln" if acc.in_sp_pr => {
                    acc.has_ln = true;
                    acc.in_ln = !self_closing;
                    if let Some(w) = find_attr(attrs, "w").and_then(|s| s.parse::<f64>().ok()) {
                        let px = w / EMU_PER_PX;
                        if px.is_finite() && px > 0.0 {
                            acc.ln_width = px;
                        }
                    }
                }
                "noFill" if acc.in_ln => acc.ln_no_fill = true,
                "srgbClr" if acc.in_ln && acc.ln_color.is_none() => {
                    acc.ln_color = normalize_argb(find_attr(attrs, "val"));
                }
                "hlinkClick" if acc.href.is_none() => {
                    if let Some(id) = find_attr(attrs, "r:id").or_else(|| find_attr(attrs, "id"))
                        && let Some(url) = draw_rels.get(id)
                        && is_safe_external_url(url)
                    {
                        acc.href = Some(url.clone());
                    }
                }
                _ => {}
            },
            XmlToken::EndElement { name } => match local_name(name) {
                "spPr" => acc.in_sp_pr = false,
                "ln" => acc.in_ln = false,
                _ => {}
            },
            _ => {}
        }
    }
    let mut m = Map::new();
    if let Some(r) = acc.rot {
        m.insert("rot".into(), json_f64(r));
    }
    if acc.flip_h {
        m.insert("flipH".into(), Value::Bool(true));
    }
    if acc.flip_v {
        m.insert("flipV".into(), Value::Bool(true));
    }
    if let Some(c) = acc.crop {
        m.insert("crop".into(), c);
    }
    if let Some(op) = acc.opacity {
        m.insert("opacity".into(), json_f64(op));
    }
    m.insert("gray".into(), Value::Bool(acc.gray));
    if acc.has_ln && !acc.ln_no_fill {
        let mut b = Map::new();
        b.insert(
            "color".into(),
            Value::String(acc.ln_color.unwrap_or_else(|| "#000000".to_string())),
        );
        b.insert("width".into(), json_f64(acc.ln_width));
        m.insert("border".into(), Value::Object(b));
    }
    if let Some(h) = acc.href {
        m.insert("href".into(), Value::String(h));
    }
    Value::Object(m)
}

#[derive(Debug, Default)]
#[allow(clippy::struct_excessive_bools)]
struct ShapeAcc {
    in_sp_pr: bool,
    in_ln: bool,
    in_solid_fill: bool,
    has_no_fill: bool,
    in_tx_body: bool,
    in_p: bool,
    in_r: bool,
    in_r_pr: bool,
    in_t: bool,
    in_cnv_pr: bool,
    prst_geom: Option<String>,
    fill: Option<String>,
    stroke: Option<String>,
    rot: Option<f64>,
    flip_h: bool,
    flip_v: bool,
    href: Option<String>,
    paragraphs: Vec<Vec<Value>>,
    cur_runs: Vec<Value>,
    cur_text: String,
    cur_bold: bool,
    cur_italic: bool,
    cur_font_size: f64,
    cur_color: Option<String>,
    entity_budget: usize,
}

impl ShapeAcc {
    fn flush_run(&mut self) {
        if self.cur_text.is_empty() {
            return;
        }
        let mut r = Map::new();
        r.insert(
            "text".into(),
            Value::String(std::mem::take(&mut self.cur_text)),
        );
        r.insert("bold".into(), Value::Bool(self.cur_bold));
        r.insert("italic".into(), Value::Bool(self.cur_italic));
        r.insert("fontSize".into(), json_f64(self.cur_font_size));
        if let Some(c) = self.cur_color.take() {
            r.insert("color".into(), Value::String(c));
        }
        self.cur_runs.push(Value::Object(r));
    }
}

/// Parses a worksheet `<sp>` shape/textbox XML fragment into a JSON object (merged with anchor geom).
#[allow(clippy::implicit_hasher, clippy::too_many_lines)]
pub fn parse_shape_fields(
    sp_xml: &str,
    draw_rels: &HashMap<String, String>,
    entries: &[ZipEntryMeta],
) -> Option<Map<String, Value>> {
    let mut acc = ShapeAcc {
        cur_font_size: 12.0,
        ..Default::default()
    };
    let Ok(mut tok) = XmlStreamTokenizer::new(sp_xml) else {
        return None;
    };
    while let Ok(Some(token)) = tok.next_token() {
        match token {
            XmlToken::StartElement {
                name,
                attrs_raw: attrs,
                self_closing,
            } => match local_name(name) {
                "cNvPr" if !self_closing => acc.in_cnv_pr = true,
                "hlinkClick" if acc.in_cnv_pr && acc.href.is_none() => {
                    if let Some(id) = find_attr(attrs, "r:id").or_else(|| find_attr(attrs, "id"))
                        && let Some(url) = draw_rels.get(id)
                        && is_safe_external_url(url)
                    {
                        acc.href = Some(url.clone());
                    }
                }
                "spPr" if !self_closing => acc.in_sp_pr = true,
                "prstGeom" if acc.in_sp_pr => {
                    acc.prst_geom = find_attr(attrs, "prst").map(ToString::to_string);
                }
                "xfrm" if acc.in_sp_pr => {
                    if let Some(r) = find_attr(attrs, "rot").and_then(|s| s.parse::<f64>().ok())
                        && r.is_finite()
                        && r != 0.0
                    {
                        acc.rot = Some(r / 60_000.0);
                    }
                    acc.flip_h = is_truthy_attr(find_attr(attrs, "flipH"));
                    acc.flip_v = is_truthy_attr(find_attr(attrs, "flipV"));
                }
                "ln" if acc.in_sp_pr && !self_closing => acc.in_ln = true,
                "noFill" if acc.in_sp_pr && !acc.in_ln => acc.has_no_fill = true,
                "solidFill" if acc.in_sp_pr && !self_closing => acc.in_solid_fill = true,
                "srgbClr" => {
                    if let Some(c) = normalize_argb(find_attr(attrs, "val")) {
                        if acc.in_r_pr && acc.cur_color.is_none() {
                            acc.cur_color = Some(c);
                        } else if acc.in_ln && acc.stroke.is_none() {
                            acc.stroke = Some(c);
                        } else if acc.in_sp_pr && acc.in_solid_fill && acc.fill.is_none() {
                            acc.fill = Some(c);
                        }
                    }
                }
                "txBody" if !self_closing => acc.in_tx_body = true,
                "p" if acc.in_tx_body && !self_closing => {
                    acc.in_p = true;
                    acc.cur_runs.clear();
                }
                "r" if acc.in_p && !self_closing => {
                    acc.in_r = true;
                    acc.cur_text.clear();
                    acc.cur_bold = false;
                    acc.cur_italic = false;
                    acc.cur_font_size = 12.0;
                    acc.cur_color = None;
                }
                "rPr" if acc.in_r => {
                    acc.cur_bold = is_truthy_attr(find_attr(attrs, "b"));
                    acc.cur_italic = is_truthy_attr(find_attr(attrs, "i"));
                    if let Some(sz) = find_attr(attrs, "sz").and_then(|s| s.parse::<f64>().ok()) {
                        let px = sz / 75.0;
                        if px.is_finite() && px > 0.0 {
                            acc.cur_font_size = px.min(512.0);
                        }
                    }
                    acc.in_r_pr = !self_closing;
                }
                "t" if acc.in_r && !self_closing => acc.in_t = true,
                _ => {}
            },
            XmlToken::Text(t) if acc.in_t => {
                let dec = decode_entities_bounded(t, &mut acc.entity_budget)
                    .unwrap_or_else(|_| t.to_string());
                acc.cur_text.push_str(&dec);
            }
            XmlToken::CData(t) if acc.in_t => acc.cur_text.push_str(t),
            XmlToken::EndElement { name } => match local_name(name) {
                "cNvPr" => acc.in_cnv_pr = false,
                "spPr" => acc.in_sp_pr = false,
                "ln" => acc.in_ln = false,
                "solidFill" => acc.in_solid_fill = false,
                "txBody" => acc.in_tx_body = false,
                "rPr" => acc.in_r_pr = false,
                "t" => acc.in_t = false,
                "r" if acc.in_r => {
                    acc.in_r = false;
                    acc.flush_run();
                }
                "p" if acc.in_p => {
                    acc.in_p = false;
                    acc.paragraphs.push(std::mem::take(&mut acc.cur_runs));
                }
                _ => {}
            },
            _ => {}
        }
    }

    if acc.has_no_fill {
        acc.fill = None;
    }
    let tx_body = find_tag_blocks(sp_xml, "txBody")
        .into_iter()
        .next()
        .unwrap_or("");
    let p_blocks = find_tag_blocks(tx_body, "p");
    let mut bullet_reader = ShapeBulletReader::new(tx_body, draw_rels, entries);
    let mut paras: Vec<Value> = Vec::with_capacity(acc.paragraphs.len());
    let mut text_lines: Vec<String> = Vec::with_capacity(acc.paragraphs.len());
    for (idx, mut runs) in acc.paragraphs.into_iter().enumerate() {
        let p_xml = p_blocks.get(idx).copied().unwrap_or("");
        let (bullet_text, pic_bullet) = bullet_reader.next_for_paragraph(p_xml);
        let has_runs = !runs.is_empty();
        if let Some(bt) = bullet_text
            && !bt.is_empty()
            && has_runs
        {
            let mut prefix_run = runs[0].clone();
            if let Some(m) = prefix_run.as_object_mut() {
                m.insert("text".into(), Value::String(format!("{bt} ")));
            }
            runs.insert(0, prefix_run);
        }
        let line: String = runs
            .iter()
            .filter_map(|r| r.get("text").and_then(Value::as_str))
            .collect();
        text_lines.push(line);
        let mut pm = Map::new();
        pm.insert("runs".into(), Value::Array(runs));
        if let Some(pb) = pic_bullet
            && has_runs
        {
            pm.insert("pictureBullet".into(), pb);
        }
        paras.push(Value::Object(pm));
    }
    let text = text_lines.join("\n");
    if text.is_empty() && acc.fill.is_none() && acc.stroke.is_none() {
        return None;
    }

    let mut out = Map::new();
    out.insert("text".into(), Value::String(text));
    let mut tb = Map::new();
    tb.insert("paragraphs".into(), Value::Array(paras));
    out.insert("textBox".into(), Value::Object(tb));
    if let Some(f) = acc.fill {
        out.insert("fill".into(), Value::String(f));
    }
    if let Some(s) = acc.stroke {
        out.insert("stroke".into(), Value::String(s));
    }
    if let Some(p) = acc.prst_geom {
        out.insert("prstGeom".into(), Value::String(p));
    }
    if let Some(r) = acc.rot {
        out.insert("rot".into(), json_f64(r));
    }
    if acc.flip_h {
        out.insert("flipH".into(), Value::Bool(true));
    }
    if acc.flip_v {
        out.insert("flipV".into(), Value::Bool(true));
    }
    if let Some(h) = acc.href {
        out.insert("href".into(), Value::String(h));
    }
    Some(out)
}
