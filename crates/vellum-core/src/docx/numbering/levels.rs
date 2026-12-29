//! Levels of `word/numbering.xml`: overrides and `w:numStyleLink` resolved per list (#2556, #2836).

use std::collections::{HashMap, HashSet};

use crate::docx::numbering::{DocxNumbering, clamp_chars};
use crate::docx::styles::{parse_toggle, twips_pt, w_attr};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::{decode_entities_bounded, find_attr};

const MAX_LEVEL_TEXT_CHARS: usize = 255;

#[derive(Debug, Clone, Default)]
#[allow(clippy::struct_excessive_bools)]
pub struct NumberingLevel {
    pub start: usize,
    pub fmt: String,
    pub text: String,
    pub text_cut: bool,
    /// The level's own `w:rPr` XML.
    pub r_pr: String,
    pub indent_left: Option<f64>,
    pub first_line_indent: Option<f64>,
    pub pic_bullet_id: Option<String>,
    pub align: Option<&'static str>,
    pub suffix: Option<&'static str>,
    pub legal: bool,
    pub restart: Option<usize>,
    pub abstract_id: Option<String>,
    pub start_override: bool,
}

#[derive(Debug, Clone)]
pub struct PicBulletDef {
    pub r_id: String,
    pub width_pt: f64,
    pub height_pt: f64,
}

type Levels = HashMap<usize, NumberingLevel>;

fn parse_css_pt(style: &str, prop: &str) -> Option<f64> {
    let lower = style.to_ascii_lowercase();
    let needle = format!("{prop}:");
    let pos = lower.find(&needle)?;
    let rest = lower[pos + needle.len()..].trim();
    let end = rest
        .find(|c: char| !c.is_ascii_digit() && c != '.')
        .unwrap_or(rest.len());
    let num = rest[..end].parse::<f64>().ok()?;
    let unit = rest[end..].trim();
    if unit.starts_with("in") {
        Some(num * 72.0)
    } else if unit.starts_with("px") {
        Some(num * 0.75)
    } else {
        Some(num)
    }
}

/// The `w:val` of the first element with this name.
fn val<'a>(xml: &'a str, tag: &str) -> Option<&'a str> {
    let block = find_tag_blocks(xml, tag).into_iter().next()?;
    w_attr(split_block(block).0, "val")
}

fn one_of(value: Option<&str>, names: [&'static str; 3]) -> Option<&'static str> {
    names.into_iter().find(|name| value == Some(name))
}

fn parse_level(body: &str, ilvl: usize) -> NumberingLevel {
    let fmt = val(body, "numFmt").unwrap_or("decimal").to_string();
    let written = val(body, "lvlText").map(|raw| {
        let mut budget = 0;
        decode_entities_bounded(raw, &mut budget).unwrap_or_else(|_| raw.to_string())
    });
    let full = written.unwrap_or_else(|| {
        if fmt == "bullet" {
            "•".to_string()
        } else {
            format!("%{}.", ilvl.saturating_add(1))
        }
    });
    let text = clamp_chars(&full, MAX_LEVEL_TEXT_CHARS);
    let ppr = find_tag_blocks(body, "pPr").into_iter().next();
    let ind = ppr
        .and_then(|p| find_tag_blocks(p, "ind").into_iter().next())
        .map_or("", |b| split_block(b).0);
    // The run properties inside `w:pPr` are not the marker's.
    let own = ppr.map_or_else(|| body.to_string(), |p| body.replacen(p, "", 1));
    NumberingLevel {
        start: val(body, "start").and_then(|v| v.parse().ok()).unwrap_or(1),
        text_cut: text.len() < full.len(),
        text: text.to_string(),
        r_pr: find_tag_blocks(&own, "rPr")
            .into_iter()
            .next()
            .map_or_else(String::new, |b| split_block(b).1.to_string()),
        indent_left: twips_pt(ind, "left")
            .or_else(|| twips_pt(ind, "start"))
            .filter(|v| *v >= 0.0),
        first_line_indent: twips_pt(ind, "firstLine")
            .or_else(|| twips_pt(ind, "hanging").map(|h| -h)),
        pic_bullet_id: val(body, "lvlPicBulletId").map(str::to_string),
        align: one_of(val(body, "lvlJc"), ["left", "center", "right"]),
        suffix: one_of(val(body, "suff"), ["nothing", "space", "tab"]),
        legal: parse_toggle(body, "isLgl") == Some(true),
        restart: val(body, "lvlRestart")
            .and_then(|v| v.parse().ok())
            .filter(|r| *r <= ilvl),
        fmt,
        ..Default::default()
    }
}

fn ilvl_of(attrs: &str) -> usize {
    w_attr(attrs, "ilvl")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0)
}

fn apply_overrides(num_body: &str, levels: &mut Levels) {
    for block in find_tag_blocks(num_body, "lvlOverride") {
        let (attrs, body) = split_block(block);
        let ilvl = ilvl_of(attrs);
        if let Some(level) = find_tag_blocks(body, "lvl").into_iter().next() {
            levels.insert(ilvl, parse_level(split_block(level).1, ilvl));
        }
        if let Some(start) = val(body, "startOverride").and_then(|v| v.parse().ok()) {
            let level = levels.entry(ilvl).or_insert_with(|| parse_level("", ilvl));
            level.start = start;
            level.start_override = true;
        }
    }
}

/// Which abstract list each one that only names a numbering style stands for.
fn style_targets(
    abstracts: &[(&str, &str)],
    abstract_of_num: &HashMap<&str, &str>,
    style_nums: &HashMap<String, String>,
) -> HashMap<String, String> {
    let mut links: HashMap<&str, &str> = HashMap::new();
    let mut requests = Vec::new();
    for &(id, body) in abstracts {
        if let Some(style) = val(body, "styleLink") {
            links.entry(style).or_insert(id);
        }
        if let Some(style) = val(body, "numStyleLink") {
            requests.push((id, style));
        }
    }
    let next: HashMap<&str, &str> = requests
        .into_iter()
        .filter_map(|(id, style)| {
            let by_style = style_nums
                .get(style)
                .and_then(|num| abstract_of_num.get(num.as_str()).copied())
                .filter(|target| *target != id);
            Some((id, by_style.or_else(|| links.get(style).copied())?))
        })
        .collect();
    let resolve = |id: &str| {
        let mut seen = HashSet::from([id.to_string()]);
        let mut target = *next.get(id)?;
        while let Some(&further) = next.get(target) {
            // A circle of links leads nowhere.
            if !seen.insert(target.to_string()) {
                return None;
            }
            target = further;
        }
        Some(target.to_string())
    };
    next.keys()
        .filter_map(|id| Some(((*id).to_string(), resolve(id)?)))
        .collect()
}

fn parse_pic_bullets(xml: &str) -> HashMap<String, PicBulletDef> {
    find_tag_blocks(xml, "numPicBullet")
        .into_iter()
        .filter_map(|block| {
            let (attrs, body) = split_block(block);
            let id = w_attr(attrs, "numPicBulletId")?;
            let image = split_block(find_tag_blocks(body, "imagedata").into_iter().next()?).0;
            let r_id = find_attr(image, "r:id").or_else(|| find_attr(image, "id"))?;
            let style = find_tag_blocks(body, "shape")
                .into_iter()
                .next()
                .and_then(|shape| find_attr(split_block(shape).0, "style"))
                .unwrap_or("");
            let size = |side: &str| parse_css_pt(style, side).unwrap_or(10.0);
            let def = PicBulletDef {
                r_id: r_id.to_string(),
                width_pt: size("width"),
                height_pt: size("height"),
            };
            Some((id.to_string(), def))
        })
        .collect()
}

/// Parses `word/numbering.xml`. `style_nums` maps a style to the list its `w:numPr` names.
#[must_use]
#[allow(clippy::implicit_hasher)]
pub fn parse_numbering_with_styles(
    xml: &str,
    style_nums: &HashMap<String, String>,
) -> DocxNumbering {
    let abstracts: Vec<(&str, &str)> = find_tag_blocks(xml, "abstractNum")
        .into_iter()
        .filter_map(|block| {
            let (attrs, body) = split_block(block);
            Some((w_attr(attrs, "abstractNumId")?, body))
        })
        .collect();
    let nums: Vec<(&str, &str, &str)> = find_tag_blocks(xml, "num")
        .into_iter()
        .filter_map(|block| {
            let (attrs, body) = split_block(block);
            Some((w_attr(attrs, "numId")?, val(body, "abstractNumId")?, body))
        })
        .collect();
    let abstract_of_num = nums.iter().map(|&(id, of, _)| (id, of)).collect();
    let targets = style_targets(&abstracts, &abstract_of_num, style_nums);
    let parsed: HashMap<&str, Levels> = abstracts
        .iter()
        .map(|&(id, body)| {
            let mut levels: Levels = find_tag_blocks(body, "lvl")
                .into_iter()
                .map(|block| {
                    let (attrs, body) = split_block(block);
                    let ilvl = ilvl_of(attrs);
                    (ilvl, parse_level(body, ilvl))
                })
                .collect();
            if levels.is_empty() {
                levels.insert(0, parse_level(body, 0));
            }
            (id, levels)
        })
        .collect();
    let mut out = DocxNumbering {
        pic_bullets: parse_pic_bullets(xml),
        ..Default::default()
    };
    for (id, of, body) in nums {
        let target = targets.get(of).map_or(of, String::as_str);
        let Some(base) = parsed.get(target).or_else(|| parsed.get(of)) else {
            continue;
        };
        let mut levels = base.clone();
        apply_overrides(body, &mut levels);
        for level in levels.values_mut() {
            level.abstract_id = Some(of.to_string());
        }
        out.nums.insert(id.to_string(), levels);
    }
    out
}

#[must_use]
pub fn parse_numbering_xml(xml: &str) -> DocxNumbering {
    parse_numbering_with_styles(xml, &HashMap::new())
}
