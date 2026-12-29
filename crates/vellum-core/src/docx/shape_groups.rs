//! DOCX `<wpg:wgp>` drawing groups and `<a:hlinkClick>` member links (#2475, #2594, #3548, #3718).

use std::collections::HashMap;

use serde::Serialize;

use crate::docx::inline_types::{DocxImageBlock, DocxPictureStyle};
use crate::docx::numbering::DocxNumbering;
use crate::docx::shapes::{DocxAnchor, DocxShapeBlock, parse_anchor, parse_single_wsp};
use crate::docx::styles::ParsedStyles;
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::find_attr;

const EMU_PER_PT: f64 = 12_700.0;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
#[allow(clippy::large_enum_variant)]
pub enum DocxGroupItem {
    Shape(Box<DocxShapeBlock>),
    Image(DocxImageBlock),
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxGroupMember {
    pub shape: DocxGroupItem,
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

fn emu_pt(raw: Option<&str>, fallback: f64) -> f64 {
    raw.and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite())
        .map_or(fallback, |v| v / EMU_PER_PT)
}

fn point(xfrm_body: &str, tag: &str, x_attr: &str, y_attr: &str) -> (f64, f64) {
    find_tag_blocks(xfrm_body, tag)
        .into_iter()
        .next()
        .map_or((0.0, 0.0), |b| {
            let a = split_block(b).0;
            (
                find_attr(a, x_attr)
                    .and_then(|s| s.parse::<f64>().ok())
                    .unwrap_or(0.0),
                find_attr(a, y_attr)
                    .and_then(|s| s.parse::<f64>().ok())
                    .unwrap_or(0.0),
            )
        })
}

fn direct_group_children(xml: &str) -> Vec<(&'static str, &str)> {
    let mut out = Vec::new();
    let mut cursor = 0usize;
    while cursor < xml.len() {
        let Some(rel) = xml[cursor..].find('<') else {
            break;
        };
        let start = cursor + rel;
        if xml[start..].starts_with("</") || xml[start..].starts_with("<?") {
            cursor = xml[start..].find('>').map_or(xml.len(), |g| start + g + 1);
            continue;
        }
        let Some(gt) = xml[start..].find('>') else {
            break;
        };
        let head = &xml[start + 1..start + gt];
        let full = head
            .split(|c: char| c.is_ascii_whitespace() || c == '/')
            .next()
            .unwrap_or("");
        let local = full.rsplit(':').next().unwrap_or(full);
        if head.ends_with('/') {
            cursor = start + gt + 1;
            continue;
        }
        let open_pat = format!("<{full}");
        let close_pat = format!("</{full}>");
        let mut depth = 1usize;
        let mut scan = start + gt + 1;
        let mut end = xml.len();
        while depth > 0 && scan < xml.len() {
            let next_o = xml[scan..].find(&open_pat).map(|i| scan + i);
            let next_c = xml[scan..].find(&close_pat).map(|i| scan + i);
            match (next_o, next_c) {
                (Some(o), Some(c)) if o < c => {
                    let after = xml.as_bytes().get(o + open_pat.len()).copied();
                    if matches!(after, Some(b' ' | b'\t' | b'\r' | b'\n' | b'>' | b'/')) {
                        let o_gt = xml[o..].find('>').map_or(xml.len(), |g| o + g);
                        if !xml[o..o_gt].ends_with('/') {
                            depth += 1;
                        }
                        scan = o_gt + 1;
                    } else {
                        scan = o + open_pat.len();
                    }
                }
                (_, Some(c)) => {
                    depth -= 1;
                    if depth == 0 {
                        end = c + close_pat.len();
                        break;
                    }
                    scan = c + close_pat.len();
                }
                _ => break,
            }
        }
        let kind = match local {
            "wsp" => Some("wsp"),
            "pic" => Some("pic"),
            _ => None,
        };
        if let Some(k) = kind {
            out.push((k, &xml[start..end]));
        }
        cursor = end;
    }
    out
}

fn parse_group_pic(
    pic_xml: &str,
    rels: &HashMap<String, SheetRel>,
    media_paths: &mut Vec<String>,
) -> Option<DocxImageBlock> {
    let body = split_block(pic_xml).1;
    let blip = find_tag_blocks(body, "blip").into_iter().next()?;
    let rid = find_attr(split_block(blip).0, "r:embed")
        .or_else(|| find_attr(split_block(blip).0, "embed"))?;
    let rel = rels.get(rid).filter(|r| !r.is_external)?;
    let path = rel.target.trim_start_matches('/').to_string();
    media_paths.push(path.clone());
    let href = find_tag_blocks(body, "hlinkClick")
        .into_iter()
        .next()
        .and_then(|hc| {
            let a = split_block(hc).0;
            find_attr(a, "r:id").or_else(|| find_attr(a, "id"))
        })
        .and_then(|id| rels.get(id))
        .map(|r| {
            let t = r.target.trim_start_matches('/');
            t.strip_prefix("word/").unwrap_or(t).to_string()
        });
    let (width_pt, height_pt) = find_tag_blocks(body, "xfrm")
        .into_iter()
        .next()
        .and_then(|x| find_tag_blocks(split_block(x).1, "ext").into_iter().next())
        .map_or((100.0, 60.0), |e| {
            let a = split_block(e).0;
            (
                emu_pt(find_attr(a, "cx"), 100.0),
                emu_pt(find_attr(a, "cy"), 60.0),
            )
        });
    Some(DocxImageBlock {
        kind: "image",
        media_path: path,
        width_pt,
        height_pt,
        alt: None,
        floating: None,
        anchor: None,
        align: None,
        picture_style: Some(DocxPictureStyle { gray: false, href }),
        keep_inline: false,
    })
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn parse_group_from_drawing(
    d_body: &str,
    styles: &ParsedStyles,
    numbering: &mut DocxNumbering,
    rels: &HashMap<String, SheetRel>,
    run_count: &mut usize,
    max_runs: usize,
    media_paths: &mut Vec<String>,
) -> Option<DocxShapeBlock> {
    let grp = find_tag_blocks(d_body, "wgp").into_iter().next()?;
    let grp_body = split_block(grp).1;
    let xfrm_body = find_tag_blocks(grp_body, "grpSpPr")
        .into_iter()
        .next()
        .and_then(|g| find_tag_blocks(split_block(g).1, "xfrm").into_iter().next())
        .map_or("", |x| split_block(x).1);
    let (sx, sy) = point(xfrm_body, "chOff", "x", "y");
    let (scx, scy) = point(xfrm_body, "chExt", "cx", "cy");
    if scx <= 0.0 || scy <= 0.0 {
        return None;
    }
    let mut members = Vec::new();
    for (kind, blk) in direct_group_children(grp_body) {
        let own_xfrm = find_tag_blocks(split_block(blk).1, "xfrm")
            .into_iter()
            .next()
            .map_or("", |x| split_block(x).1);
        let (x, y) = point(own_xfrm, "off", "x", "y");
        let (cx, cy) = point(own_xfrm, "ext", "cx", "cy");
        let item = if kind == "pic" {
            parse_group_pic(blk, rels, media_paths).map(DocxGroupItem::Image)
        } else {
            Some(DocxGroupItem::Shape(Box::new(parse_single_wsp(
                blk,
                d_body,
                styles,
                numbering,
                rels,
                run_count,
                max_runs,
                media_paths,
            ))))
        };
        if let Some(shape) = item {
            members.push(DocxGroupMember {
                shape,
                left: (x - sx) / scx,
                top: (y - sy) / scy,
                width: cx / scx,
                height: cy / scy,
            });
        }
    }
    if members.is_empty() {
        return None;
    }
    let (width_pt, height_pt) = find_tag_blocks(d_body, "extent").into_iter().next().map_or(
        (scx / EMU_PER_PT, scy / EMU_PER_PT),
        |e| {
            let a = split_block(e).0;
            (
                emu_pt(find_attr(a, "cx"), scx / EMU_PER_PT),
                emu_pt(find_attr(a, "cy"), scy / EMU_PER_PT),
            )
        },
    );
    let anchor: Option<DocxAnchor> = parse_anchor(d_body);
    Some(DocxShapeBlock {
        kind: "shape",
        shape_type: "group".to_string(),
        width_pt,
        height_pt,
        fill: None,
        stroke: None,
        text: None,
        anchor,
        textbox: None,
        members: Some(members),
    })
}
