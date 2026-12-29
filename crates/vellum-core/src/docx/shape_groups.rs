//! Wordprocessing drawing groups, nested placement, and picture members.

use std::collections::HashMap;

use serde::Serialize;

use crate::docx::inline_types::DocxImageBlock;
use crate::docx::media::parse_picture;
use crate::docx::numbering::DocxNumbering;
use crate::docx::shapes::{
    DocxShapeBlock, DrawingTransform, drawing_transform, parse_anchor, parse_single_wsp,
    shape_extent,
};
use crate::docx::styles::ParsedStyles;
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::{find_tag_blocks, tags};
use crate::xlsx::links::SheetRel;
use crate::xml_stream::{find_attr, local_name};

const MAX_GROUP_DEPTH: usize = 32;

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

#[derive(Clone, Copy)]
struct BoxCoords {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl BoxCoords {
    fn map(self, bounds: Self) -> Self {
        Self {
            x: (self.x - bounds.x) / bounds.width,
            y: (self.y - bounds.y) / bounds.height,
            width: self.width / bounds.width,
            height: self.height / bounds.height,
        }
    }
}

struct GroupSpace {
    bounds: BoxCoords,
    children: BoxCoords,
    transform: DrawingTransform,
}

fn first<'a>(xml: &'a str, tag: &str) -> Option<&'a str> {
    find_tag_blocks(xml, tag).into_iter().next()
}

fn box_coords(xml: &str, off: &str, ext: &str) -> BoxCoords {
    let off = first(xml, off).map_or("", |tag| split_block(tag).0);
    let ext = first(xml, ext).map_or("", |tag| split_block(tag).0);
    let read = |attrs, key| {
        find_attr(attrs, key)
            .and_then(|value| value.parse::<f64>().ok())
            .filter(|value| value.is_finite())
            .unwrap_or(0.0)
    };
    BoxCoords {
        x: read(off, "x"),
        y: read(off, "y"),
        width: read(ext, "cx"),
        height: read(ext, "cy"),
    }
}

fn child_space(xml: &str) -> Option<GroupSpace> {
    let props = split_block(first(xml, "grpSpPr")?).1;
    let xfrm = split_block(first(props, "xfrm")?).1;
    let children = box_coords(xfrm, "chOff", "chExt");
    if children.width.abs() < f64::MIN_POSITIVE || children.height.abs() < f64::MIN_POSITIVE {
        return None;
    }
    Some(GroupSpace {
        bounds: box_coords(xfrm, "off", "ext"),
        children,
        transform: drawing_transform(props),
    })
}

fn direct_group_children(xml: &str) -> Vec<(&str, &str)> {
    let mut out = Vec::new();
    let mut depth = 0usize;
    let mut open = None;
    for (start, tag) in tags(xml) {
        if tag.closing {
            depth = depth.saturating_sub(1);
            if depth == 0
                && let Some((kind, open)) = open.take()
            {
                out.push((kind, &xml[open..tag.end]));
            }
        } else if !tag.self_closing {
            if depth == 0 && matches!(local_name(tag.name), "wsp" | "grpSp" | "pic") {
                open = Some((local_name(tag.name), start));
            }
            depth += 1;
        }
    }
    out
}

fn change_transform(shape: &mut DocxGroupItem, update: impl FnOnce(&mut DrawingTransform)) {
    match shape {
        DocxGroupItem::Shape(shape) => update(&mut shape.transform),
        DocxGroupItem::Image(image) => {
            if let Some(style) = &mut image.picture_style {
                let mut transform = DrawingTransform {
                    rot: style.rot,
                    flip_h: style.flip_h.then_some(true),
                    flip_v: style.flip_v.then_some(true),
                };
                update(&mut transform);
                style.rot = transform.rot;
                style.flip_h = transform.flip_h.unwrap_or(false);
                style.flip_v = transform.flip_v.unwrap_or(false);
            }
        }
    }
}

fn mirror(member: &mut DocxGroupMember, h: bool, v: bool) {
    if h {
        member.left = 1.0 - member.left - member.width;
    }
    if v {
        member.top = 1.0 - member.top - member.height;
    }
    change_transform(&mut member.shape, |own| {
        if h != v {
            own.rot = own.rot.map(|r| -r);
        }
        own.flip_h = Some(own.flip_h.unwrap_or(false) != h);
        own.flip_v = Some(own.flip_v.unwrap_or(false) != v);
    });
}

fn place_nested(
    member: &mut DocxGroupMember,
    box_in_parent: BoxCoords,
    parent: BoxCoords,
    rot: Option<f64>,
) {
    member.left = box_in_parent.x + member.left * box_in_parent.width;
    member.top = box_in_parent.y + member.top * box_in_parent.height;
    member.width *= box_in_parent.width;
    member.height *= box_in_parent.height;
    if let Some(degrees) = rot {
        let (sin, cos) = degrees.to_radians().sin_cos();
        let mx = box_in_parent.x + box_in_parent.width / 2.0;
        let my = box_in_parent.y + box_in_parent.height / 2.0;
        let dx = (member.left + member.width / 2.0 - mx) * parent.width;
        let dy = (member.top + member.height / 2.0 - my) * parent.height;
        member.left = mx + (dx * cos - dy * sin) / parent.width - member.width / 2.0;
        member.top = my + (dx * sin + dy * cos) / parent.height - member.height / 2.0;
        change_transform(&mut member.shape, |own| {
            own.rot = Some(own.rot.unwrap_or(0.0) + degrees);
        });
    }
}

struct GroupEnv<'a> {
    styles: &'a ParsedStyles,
    numbering: &'a mut DocxNumbering,
    rels: &'a HashMap<String, SheetRel>,
    run_count: &'a mut usize,
    max_runs: usize,
    media_paths: &'a mut Vec<String>,
}

fn read_group_member(xml: &str, kind: &str, env: &mut GroupEnv<'_>) -> Option<DocxGroupItem> {
    if kind == "pic" {
        let image = parse_picture(xml, env.rels)?;
        env.media_paths.push(image.media_path.clone());
        Some(DocxGroupItem::Image(image))
    } else {
        Some(DocxGroupItem::Shape(Box::new(parse_single_wsp(
            xml,
            "",
            env.styles,
            env.numbering,
            env.rels,
            env.run_count,
            env.max_runs,
            env.media_paths,
        ))))
    }
}

fn members(
    xml: &str,
    group: &GroupSpace,
    env: &mut GroupEnv<'_>,
    depth: usize,
) -> Vec<DocxGroupMember> {
    let mut members = Vec::new();
    for (kind, child) in direct_group_children(xml) {
        let body = split_block(child).1;
        if kind == "grpSp" {
            if depth < MAX_GROUP_DEPTH
                && let Some(inner) = child_space(body)
            {
                let placement = inner.bounds.map(group.children);
                let nested = self::members(body, &inner, env, depth + 1);
                members.extend(nested.into_iter().map(|mut member| {
                    place_nested(&mut member, placement, group.children, inner.transform.rot);
                    member
                }));
            }
        } else if let Some(shape) = read_group_member(child, kind, env) {
            let xfrm = first(body, "xfrm").map_or("", |tag| split_block(tag).1);
            let bounds = box_coords(xfrm, "off", "ext").map(group.children);
            members.push(DocxGroupMember {
                shape,
                left: bounds.x,
                top: bounds.y,
                width: bounds.width,
                height: bounds.height,
            });
        }
    }
    let h = group.transform.flip_h.unwrap_or(false);
    let v = group.transform.flip_v.unwrap_or(false);
    if h || v {
        for member in &mut members {
            mirror(member, h, v);
        }
    }
    members.retain(|m| {
        [m.left, m.top, m.width, m.height]
            .iter()
            .all(|v| v.is_finite())
    });
    members
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn parse_group_from_drawing(
    drawing: &str,
    styles: &ParsedStyles,
    numbering: &mut DocxNumbering,
    rels: &HashMap<String, SheetRel>,
    run_count: &mut usize,
    max_runs: usize,
    media_paths: &mut Vec<String>,
) -> Option<DocxShapeBlock> {
    let body = split_block(first(drawing, "wgp")?).1;
    let group = child_space(body)?;
    let mut env = GroupEnv {
        styles,
        numbering,
        rels,
        run_count,
        max_runs,
        media_paths,
    };
    let members = members(body, &group, &mut env, 1);
    if members.is_empty() {
        return None;
    }
    let (width_pt, height_pt) = shape_extent("", drawing);
    Some(DocxShapeBlock {
        kind: "shape",
        shape_type: "group".to_string(),
        width_pt,
        height_pt,
        fill: None,
        stroke: None,
        text: None,
        anchor: parse_anchor(drawing),
        textbox: None,
        members: Some(members),
        transform: DrawingTransform::default(),
        style: None,
        theme_source: None,
        group_rot: group.transform.rot,
    })
}
