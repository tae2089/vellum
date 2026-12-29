//! DOCX `word/numbering.xml` multi-level numbering & picture bullet resolver (#3890, #2768, #3366).

use std::collections::HashMap;

use crate::docx::numbering_fmt::format_num_value;
use crate::docx::styles::{DocxStyleDef, parse_rpr_style, twips_pt, w_attr};
use crate::docx::types::{DocxImageBlock, DocxRunStyle};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::find_attr;

#[derive(Debug, Clone)]
pub struct NumberingLevel {
    pub start: usize,
    pub fmt: String,
    pub lvl_text: String,
    pub r_pr: DocxStyleDef,
    pub indent_left: Option<f64>,
    pub first_line_indent: Option<f64>,
    pub pic_bullet_id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct PicBulletDef {
    pub r_id: String,
    pub width_pt: f64,
    pub height_pt: f64,
}

#[derive(Debug, Default)]
pub struct ListMarkerOutput {
    pub marker: Option<String>,
    pub marker_style: Option<DocxRunStyle>,
    pub indent_left: Option<f64>,
    pub first_line_indent: Option<f64>,
    pub pic_bullet: Option<DocxImageBlock>,
}

#[derive(Debug, Default)]
pub struct DocxNumbering {
    abstract_nums: HashMap<String, HashMap<usize, NumberingLevel>>,
    nums: HashMap<String, String>,
    overrides: HashMap<(String, usize), usize>,
    pic_bullets: HashMap<String, PicBulletDef>,
    counters: HashMap<(String, usize), usize>,
    pub warnings: Vec<String>,
    pub missing_pic_bullet: bool,
}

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

#[must_use]
#[allow(clippy::too_many_lines)]
pub fn parse_numbering_xml(xml: &str) -> DocxNumbering {
    let mut out = DocxNumbering::default();
    for pb in find_tag_blocks(xml, "numPicBullet") {
        let (attrs, body) = split_block(pb);
        let Some(id) = w_attr(attrs, "numPicBulletId") else {
            continue;
        };
        let Some(img) = find_tag_blocks(body, "imagedata").into_iter().next() else {
            continue;
        };
        let ia = split_block(img).0;
        let Some(rid) = find_attr(ia, "r:id").or_else(|| find_attr(ia, "id")) else {
            continue;
        };
        let (width_pt, height_pt) = find_tag_blocks(body, "shape")
            .into_iter()
            .next()
            .and_then(|sh| find_attr(split_block(sh).0, "style"))
            .map_or((10.0, 10.0), |st| {
                (
                    parse_css_pt(st, "width").unwrap_or(10.0),
                    parse_css_pt(st, "height").unwrap_or(10.0),
                )
            });
        out.pic_bullets.insert(
            id.to_string(),
            PicBulletDef {
                r_id: rid.to_string(),
                width_pt,
                height_pt,
            },
        );
    }
    for abs in find_tag_blocks(xml, "abstractNum") {
        let (attrs, body) = split_block(abs);
        let Some(abs_id) = w_attr(attrs, "abstractNumId") else {
            continue;
        };
        let mut levels = HashMap::new();
        for lvl in find_tag_blocks(body, "lvl") {
            let (la, lb) = split_block(lvl);
            let ilvl = w_attr(la, "ilvl")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(0);
            let start = find_tag_blocks(lb, "start")
                .into_iter()
                .next()
                .and_then(|b| w_attr(split_block(b).0, "val")?.parse::<usize>().ok())
                .unwrap_or(1);
            let fmt = find_tag_blocks(lb, "numFmt")
                .into_iter()
                .next()
                .and_then(|b| w_attr(split_block(b).0, "val"))
                .unwrap_or("decimal")
                .to_string();
            let lvl_text = find_tag_blocks(lb, "lvlText")
                .into_iter()
                .next()
                .and_then(|b| w_attr(split_block(b).0, "val").map(str::to_string))
                .unwrap_or_else(|| {
                    if fmt == "bullet" {
                        "•".to_string()
                    } else {
                        format!("%{}.", ilvl + 1)
                    }
                });
            let r_pr = find_tag_blocks(lb, "rPr")
                .into_iter()
                .next()
                .map_or_else(DocxStyleDef::default, |b| parse_rpr_style(split_block(b).1));
            let (indent_left, first_line_indent) = find_tag_blocks(lb, "pPr")
                .into_iter()
                .next()
                .and_then(|p| find_tag_blocks(split_block(p).1, "ind").into_iter().next())
                .map_or((None, None), |ind| {
                    let a = split_block(ind).0;
                    (
                        twips_pt(a, "left").or_else(|| twips_pt(a, "start")),
                        twips_pt(a, "firstLine").or_else(|| twips_pt(a, "hanging").map(|h| -h)),
                    )
                });
            let pic_bullet_id = find_tag_blocks(lb, "lvlPicBulletId")
                .into_iter()
                .next()
                .and_then(|b| w_attr(split_block(b).0, "val").map(str::to_string));
            levels.insert(
                ilvl,
                NumberingLevel {
                    start,
                    fmt,
                    lvl_text,
                    r_pr,
                    indent_left,
                    first_line_indent,
                    pic_bullet_id,
                },
            );
        }
        out.abstract_nums.insert(abs_id.to_string(), levels);
    }
    for num in find_tag_blocks(xml, "num") {
        let (attrs, body) = split_block(num);
        let Some(num_id) = w_attr(attrs, "numId") else {
            continue;
        };
        if let Some(abs_ref) = find_tag_blocks(body, "abstractNumId").into_iter().next()
            && let Some(abs_id) = w_attr(split_block(abs_ref).0, "val")
        {
            out.nums.insert(num_id.to_string(), abs_id.to_string());
        }
        for ov in find_tag_blocks(body, "lvlOverride") {
            let (oa, ob) = split_block(ov);
            let Some(ilvl) = w_attr(oa, "ilvl").and_then(|v| v.parse::<usize>().ok()) else {
                continue;
            };
            if let Some(so) = find_tag_blocks(ob, "startOverride").into_iter().next()
                && let Some(val) = w_attr(split_block(so).0, "val").and_then(|v| v.parse().ok())
            {
                out.overrides.insert((num_id.to_string(), ilvl), val);
            }
        }
    }
    out
}

fn style_from_def(def: &DocxStyleDef, base: &DocxRunStyle) -> DocxRunStyle {
    DocxRunStyle {
        bold: def.bold.unwrap_or(base.bold),
        italic: def.italic.unwrap_or(base.italic),
        underline: def.underline.unwrap_or(base.underline),
        strike: def.strike.unwrap_or(base.strike),
        font_size: def.font_size.unwrap_or(base.font_size),
        color: def.color.clone().unwrap_or_else(|| base.color.clone()),
        font_family: def
            .font_family
            .clone()
            .or_else(|| def.h_ansi_font.clone())
            .unwrap_or_else(|| base.font_family.clone()),
        highlight: def.highlight.clone().or_else(|| base.highlight.clone()),
        ..DocxRunStyle::default()
    }
}

impl DocxNumbering {
    #[allow(clippy::too_many_lines)]
    pub fn next_marker_full(
        &mut self,
        num_id: &str,
        ilvl: usize,
        mark_rpr: &DocxStyleDef,
        base_style: &DocxRunStyle,
        num_rels: Option<&HashMap<String, SheetRel>>,
        existing_media: Option<&[String]>,
    ) -> Option<ListMarkerOutput> {
        let abs_id = self.nums.get(num_id)?.clone();
        let abs = self.abstract_nums.get(&abs_id)?;
        let level_def = abs.get(&ilvl)?.clone();
        let start = self
            .overrides
            .get(&(num_id.to_string(), ilvl))
            .copied()
            .unwrap_or(level_def.start);
        let has_override = self.overrides.keys().any(|(n, _)| n == num_id);
        let scope = if has_override {
            format!("n:{num_id}")
        } else {
            format!("a:{abs_id}")
        };
        let key = (scope.clone(), ilvl);
        let entry = self.counters.entry(key).or_insert(start.saturating_sub(1));
        *entry += 1;
        // Reset deeper levels when an outer level increments.
        self.counters
            .retain(|(s, level), _| s != &scope || *level <= ilvl);

        let indent_pt = level_def
            .indent_left
            .or_else(|| (ilvl > 0).then(|| f64::from(u32::try_from(ilvl).unwrap_or(0)) * 18.0));
        let mut m_def = mark_rpr.clone();
        m_def.apply_rpr_over(&level_def.r_pr);
        let marker_style = (m_def.bold.is_some()
            || m_def.italic.is_some()
            || m_def.underline.is_some()
            || m_def.strike.is_some()
            || m_def.font_size.is_some()
            || m_def.color.is_some()
            || m_def.font_family.is_some())
        .then(|| style_from_def(&m_def, base_style));

        if level_def.r_pr.vanish == Some(true) {
            return Some(ListMarkerOutput {
                marker: None,
                marker_style: None,
                indent_left: indent_pt,
                first_line_indent: level_def.first_line_indent,
                pic_bullet: None,
            });
        }

        if let Some(pb_id) = &level_def.pic_bullet_id
            && let Some(pb) = self.pic_bullets.get(pb_id)
        {
            let resolved = num_rels
                .and_then(|rels| rels.get(&pb.r_id))
                .filter(|rel| !rel.is_external)
                .map(|rel| rel.target.trim_start_matches('/').to_string());
            let found = resolved.filter(|path| {
                existing_media.is_none_or(|list| list.iter().any(|e| e.eq_ignore_ascii_case(path)))
            });
            if let Some(path) = found {
                return Some(ListMarkerOutput {
                    // Layout checks `para.listMarker` to attach `listMarkerImage` and hides the glyph.
                    marker: Some("•".to_string()),
                    marker_style,
                    indent_left: indent_pt,
                    first_line_indent: level_def.first_line_indent,
                    pic_bullet: Some(DocxImageBlock {
                        kind: "image",
                        media_path: path,
                        width_pt: pb.width_pt,
                        height_pt: pb.height_pt,
                        alt: None,
                        floating: None,
                        anchor: None,
                        align: None,
                        picture_style: None,
                        keep_inline: false,
                    }),
                });
            }
            self.missing_pic_bullet = true;
            return Some(ListMarkerOutput {
                marker: Some("•".to_string()),
                marker_style,
                indent_left: indent_pt,
                first_line_indent: level_def.first_line_indent,
                pic_bullet: None,
            });
        }

        if level_def.fmt == "bullet" {
            let marker = if level_def.lvl_text.is_empty() {
                "•".to_string()
            } else {
                level_def.lvl_text.clone()
            };
            return Some(ListMarkerOutput {
                marker: Some(marker),
                marker_style,
                indent_left: indent_pt,
                first_line_indent: level_def.first_line_indent,
                pic_bullet: None,
            });
        }

        let mut text = level_def.lvl_text.clone();
        for lv in 0..9usize {
            let needle = format!("%{}", lv + 1);
            if !text.contains(&needle) {
                continue;
            }
            let Some(lv_def) = abs.get(&lv) else {
                continue;
            };
            let lv_start = self
                .overrides
                .get(&(num_id.to_string(), lv))
                .copied()
                .unwrap_or(lv_def.start);
            let val = self
                .counters
                .get(&(scope.clone(), lv))
                .copied()
                .unwrap_or(lv_start);
            let formatted = format_num_value(val, &lv_def.fmt, &mut self.warnings);
            text = text.replace(&needle, &formatted);
        }
        Some(ListMarkerOutput {
            marker: Some(text),
            marker_style,
            indent_left: indent_pt,
            first_line_indent: level_def.first_line_indent,
            pic_bullet: None,
        })
    }

    pub fn next_marker(&mut self, num_id: &str, ilvl: usize) -> Option<(String, f64)> {
        let out = self.next_marker_full(
            num_id,
            ilvl,
            &DocxStyleDef::default(),
            &DocxRunStyle::default(),
            None,
            None,
        )?;
        Some((out.marker?, out.indent_left.unwrap_or(0.0)))
    }
}

#[cfg(test)]
mod tests {
    use super::parse_numbering_xml;

    #[test]
    fn omitted_bullet_lvl_text_defaults_to_bullet_glyph() {
        let xml = r#"<w:numbering>
            <w:abstractNum w:abstractNumId="1"><w:lvl><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
            <w:num w:numId="10"><w:abstractNumId w:val="1"/></w:num>
        </w:numbering>"#;
        let mut num = parse_numbering_xml(xml);
        assert_eq!(num.next_marker("10", 0), Some(("•".to_string(), 0.0)));
    }
}
