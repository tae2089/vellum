//! Picture style and shape parts of a worksheet drawing (#3874).

use std::collections::HashMap;

use serde_json::{Map, Value};

use crate::xlsx::chart_part::{media_paths, within_root};
use crate::xlsx::colors::normalize_argb;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::is_safe_external_url;
use crate::xlsx::sheet_meta::is_truthy_attr;
use crate::xlsx::smartart::split_block;
use crate::xlsx::zip::ZipEntryMeta;
use crate::xml_stream::{XmlStreamTokenizer, XmlToken, find_attr, local_name};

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

/// The cut edges of a picture as fractions; `None` when nothing or everything is cut away.
fn read_crop(attrs: &str) -> Option<Value> {
    let [l, t, r, b] = ["l", "t", "r", "b"].map(|side| {
        find_attr(attrs, side)
            .and_then(|raw| raw.parse::<f64>().ok())
            .filter(|v| v.is_finite())
            .map_or(0.0, |v| v.trunc() / 100_000.0)
    });
    if l + r >= 1.0 || t + b >= 1.0 || [l, t, r, b].iter().all(|&v| v == 0.0) {
        return None;
    }
    let sides = [("l", l), ("t", t), ("r", r), ("b", b)];
    Some(Value::Object(
        sides
            .into_iter()
            .map(|(side, v)| (side.to_string(), json_f64(v)))
            .collect(),
    ))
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
                    acc.crop = read_crop(attrs);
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

/// The first safe link of a shape's own properties.
fn shape_href(sp_xml: &str, draw_rels: &HashMap<String, String>) -> Option<String> {
    if !sp_xml.contains("hlinkClick") {
        return None;
    }
    let props = find_tag_blocks(sp_xml, "cNvPr").into_iter().next()?;
    let link = find_tag_blocks(split_block(props).1, "hlinkClick")
        .into_iter()
        .next()?;
    let url = draw_rels.get(find_attr(split_block(link).0, "r:id")?)?;
    is_safe_external_url(url).then(|| url.clone())
}

/// Hands a shape's XML to the DrawingML reader every Office format shares, with what its
/// relationships resolve to. `part_xml` is the drawing the shape was found in.
#[allow(clippy::implicit_hasher)]
pub fn shape_part(
    part_xml: &str,
    sp_xml: &str,
    draw_rels: &HashMap<String, String>,
    entries: &[ZipEntryMeta],
) -> Map<String, Value> {
    let mut out = Map::new();
    if sp_xml.contains("buBlip")
        && let Some(pictures) = media_paths(
            draw_rels.iter().map(|(id, path)| (id, path.as_str())),
            entries,
        )
    {
        out.insert("shapePictures".into(), pictures);
    }
    if let Some(href) = shape_href(sp_xml, draw_rels) {
        out.insert("href".into(), Value::String(href));
    }
    out.insert(
        "shapeXml".into(),
        Value::String(within_root(part_xml, sp_xml)),
    );
    out
}
