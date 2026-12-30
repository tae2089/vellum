//! PPTX custom geometry, paragraphs, and XML child-block helpers (#3883).

use crate::pptx::text::xml::children;
use crate::pptx::theme::split_block;
use crate::pptx::types::{PptxCustomGeom, PptxCustomPath, PptxPathCommand};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::find_attr;

pub(crate) const DEFAULT_BOX: BoxPt = BoxPt {
    x: 40.0,
    y: 40.0,
    w: 640.0,
    h: 120.0,
};

#[must_use]
pub(crate) fn is_pptx_node_hidden(body: &str) -> bool {
    let Some(c_nv_pr) = find_tag_blocks(body, "cNvPr").into_iter().next() else {
        return false;
    };
    let hidden = find_attr(split_block(c_nv_pr).0, "hidden");
    hidden.is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"))
}

#[derive(Debug, Clone, Copy)]
pub struct BoxPt {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Turn (degrees) and mirroring of a shape.
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct Turn {
    pub rot: f64,
    pub flip_h: bool,
    pub flip_v: bool,
}

/// Where the children of the groups around a shape end up (#1518, #1676).
#[derive(Debug, Clone, Copy)]
pub struct GroupTransform {
    pub x: f64,
    pub y: f64,
    pub ch_x: f64,
    pub ch_y: f64,
    pub sx: f64,
    pub sy: f64,
    pub w: f64,
    pub h: f64,
    pub rot: f64,
    pub flip_h: bool,
    pub flip_v: bool,
}

impl Default for GroupTransform {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            ch_x: 0.0,
            ch_y: 0.0,
            sx: 1.0,
            sy: 1.0,
            w: 0.0,
            h: 0.0,
            rot: 0.0,
            flip_h: false,
            flip_v: false,
        }
    }
}

impl GroupTransform {
    #[must_use]
    pub fn map(&self, b: BoxPt) -> BoxPt {
        let moved = BoxPt {
            x: self.x + (b.x - self.ch_x) * self.sx,
            y: self.y + (b.y - self.ch_y) * self.sy,
            w: b.w * self.sx,
            h: b.h * self.sy,
        };
        if self.rot == 0.0 && !self.flip_h && !self.flip_v {
            return moved;
        }
        let BoxPt { x, y, w, h } = moved;
        let (cx, cy) = (self.x + self.w / 2.0, self.y + self.h / 2.0);
        let dx = (x + w / 2.0 - cx) * if self.flip_h { -1.0 } else { 1.0 };
        let dy = (y + h / 2.0 - cy) * if self.flip_v { -1.0 } else { 1.0 };
        let (sin, cos) = self.rot.to_radians().sin_cos();
        BoxPt {
            x: cx + dx * cos - dy * sin - w / 2.0,
            y: cy + dx * sin + dy * cos - h / 2.0,
            w,
            h,
        }
    }

    /// The turn of a child as seen on the slide.
    #[must_use]
    pub(crate) fn turn(&self, own: Turn) -> Turn {
        if self.rot == 0.0 && !self.flip_h && !self.flip_v {
            return own;
        }
        // A mirroring on one axis mirrors the child's angle.
        let mirrored = self.flip_h != self.flip_v;
        Turn {
            rot: if mirrored { -own.rot } else { own.rot } + self.rot,
            flip_h: own.flip_h != self.flip_h,
            flip_v: own.flip_v != self.flip_v,
        }
    }

    /// This transform followed inwards by a group's own `a:xfrm`.
    #[must_use]
    pub(crate) fn compose(&self, xfrm: &str, own: Turn) -> Self {
        let attrs_of = |name| {
            find_tag_blocks(xfrm, name)
                .into_iter()
                .next()
                .map_or("", |b| split_block(b).0)
        };
        let pt = |element: &str, name, other: f64| parse_emu_pt(element, name).unwrap_or(other);
        let (off, ext) = (attrs_of("off"), attrs_of("ext"));
        let (ch_off, ch_ext) = (attrs_of("chOff"), attrs_of("chExt"));
        let (off_x, off_y) = (pt(off, "x", 0.0), pt(off, "y", 0.0));
        let (ext_w, ext_h) = (pt(ext, "cx", 0.0), pt(ext, "cy", 0.0));
        let (ch_w, ch_h) = (pt(ch_ext, "cx", ext_w), pt(ch_ext, "cy", ext_h));
        let scale = |ch: f64, own: f64| if ch > 0.0 && own > 0.0 { own / ch } else { 1.0 };
        let local = BoxPt {
            x: off_x,
            y: off_y,
            w: if ext_w > 0.0 { ext_w } else { ch_w },
            h: if ext_h > 0.0 { ext_h } else { ch_h },
        };
        let mapped = self.map(local);
        let mirrored = self.flip_h != self.flip_v;
        Self {
            x: mapped.x,
            y: mapped.y,
            ch_x: pt(ch_off, "x", off_x),
            ch_y: pt(ch_off, "y", off_y),
            sx: self.sx * scale(ch_w, ext_w),
            sy: self.sy * scale(ch_h, ext_h),
            w: mapped.w,
            h: mapped.h,
            rot: self.rot + if mirrored { -own.rot } else { own.rot },
            flip_h: self.flip_h != own.flip_h,
            flip_v: self.flip_v != own.flip_v,
        }
    }
}

pub(crate) const EMU_PER_PT: f64 = 12_700.0;

pub(crate) fn parse_emu_pt(attrs: &str, name: &str) -> Option<f64> {
    find_attr(attrs, name)
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite())
        .map(|v| v / EMU_PER_PT)
}

pub(crate) fn read_box_from_xfrm(xfrm_body: &str) -> Option<BoxPt> {
    let off = find_tag_blocks(xfrm_body, "off")
        .into_iter()
        .next()
        .map(|b| split_block(b).0)?;
    let ext = find_tag_blocks(xfrm_body, "ext")
        .into_iter()
        .next()
        .map(|b| split_block(b).0)?;
    Some(BoxPt {
        x: parse_emu_pt(off, "x").unwrap_or(0.0),
        y: parse_emu_pt(off, "y").unwrap_or(0.0),
        w: parse_emu_pt(ext, "cx")?,
        h: parse_emu_pt(ext, "cy")?,
    })
}

pub(crate) fn parse_xfrm_rot_deg(xfrm_attrs: &str) -> Option<f64> {
    find_attr(xfrm_attrs, "rot")
        .and_then(|v| v.parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v != 0.0)
        .map(|v| v / 60_000.0)
}

/// `rot`, `flipH` and `flipV` of an `a:xfrm` element.
pub(crate) fn parse_turn(xfrm: &str) -> Turn {
    let attrs = split_block(xfrm).0;
    let on = |name| matches!(find_attr(attrs, name), Some("1" | "true"));
    Turn {
        rot: parse_xfrm_rot_deg(attrs).unwrap_or(0.0),
        flip_h: on("flipH"),
        flip_v: on("flipV"),
    }
}

fn pt_xy(s: &str) -> (f64, f64) {
    let x = find_attr(s, "x")
        .and_then(|v| v.parse::<f64>().ok())
        .unwrap_or(0.0);
    let y = find_attr(s, "y")
        .and_then(|v| v.parse::<f64>().ok())
        .unwrap_or(0.0);
    (x, y)
}

fn push_path_cmd(commands: &mut Vec<PptxPathCommand>, name: &str, tag: &str, inner: &str) {
    match name {
        "moveTo" => {
            if let Some(p) = find_tag_blocks(inner, "pt").into_iter().next() {
                let (x, y) = pt_xy(split_block(p).0);
                commands.push(PptxPathCommand::MoveTo { x, y });
            }
        }
        "lnTo" => {
            if let Some(p) = find_tag_blocks(inner, "pt").into_iter().next() {
                let (x, y) = pt_xy(split_block(p).0);
                commands.push(PptxPathCommand::LnTo { x, y });
            }
        }
        "cubicBezTo" => {
            let pts = find_tag_blocks(inner, "pt");
            if pts.len() >= 3 {
                let (x1, y1) = pt_xy(split_block(pts[0]).0);
                let (x2, y2) = pt_xy(split_block(pts[1]).0);
                let (x, y) = pt_xy(split_block(pts[2]).0);
                commands.push(PptxPathCommand::CubicBezTo {
                    x1,
                    y1,
                    x2,
                    y2,
                    x,
                    y,
                });
            }
        }
        "quadBezTo" => {
            let pts = find_tag_blocks(inner, "pt");
            if pts.len() >= 2 {
                let (x1, y1) = pt_xy(split_block(pts[0]).0);
                let (x, y) = pt_xy(split_block(pts[1]).0);
                commands.push(PptxPathCommand::QuadBezTo { x1, y1, x, y });
            }
        }
        "arcTo" => {
            let num = |k: &str| {
                find_attr(tag, k)
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(0.0)
            };
            commands.push(PptxPathCommand::ArcTo {
                w_r: num("wR"),
                h_r: num("hR"),
                st_ang: num("stAng"),
                sw_ang: num("swAng"),
            });
        }
        "close" => commands.push(PptxPathCommand::Close),
        _ => {}
    }
}

pub(crate) fn parse_custom_geom(sp_pr_body: &str) -> Option<PptxCustomGeom> {
    let cust = find_tag_blocks(sp_pr_body, "custGeom").into_iter().next()?;
    let path_lst = find_tag_blocks(split_block(cust).1, "pathLst")
        .into_iter()
        .next()?;
    let mut paths = Vec::new();
    for path_blk in find_tag_blocks(split_block(path_lst).1, "path") {
        let (attrs, body) = split_block(path_blk);
        let w = find_attr(attrs, "w").and_then(|s| s.parse::<f64>().ok());
        let h = find_attr(attrs, "h").and_then(|s| s.parse::<f64>().ok());
        let mut commands = Vec::new();
        let mut cursor = 0usize;
        while let Some(rel) = body[cursor..].find('<') {
            let start = cursor + rel;
            if body[start..].starts_with("</") || body[start..].starts_with("<?") {
                cursor = body[start..]
                    .find('>')
                    .map_or(body.len(), |g| start + g + 1);
                continue;
            }
            let Some(gt) = body[start..].find('>') else {
                break;
            };
            let tag_end = start + gt;
            let tag = &body[start + 1..tag_end];
            let full_name = tag
                .split(|c: char| c.is_ascii_whitespace() || c == '/')
                .next()
                .unwrap_or("");
            let name = crate::xml_stream::local_name(full_name);
            let is_self = tag.ends_with('/');
            let close = format!("</{full_name}>");
            let (inner, next_start) = if is_self {
                ("", tag_end + 1)
            } else {
                body[tag_end + 1..]
                    .find(&close)
                    .map_or(("", body.len()), |c| {
                        (
                            &body[tag_end + 1..tag_end + 1 + c],
                            tag_end + 1 + c + close.len(),
                        )
                    })
            };
            push_path_cmd(&mut commands, name, tag, inner);
            cursor = next_start;
        }
        paths.push(PptxCustomPath {
            w,
            h,
            commands,
            fill: find_attr(attrs, "fill").map(str::to_string),
            stroke: matches!(find_attr(attrs, "stroke"), Some("0" | "false")).then_some(false),
        });
    }
    (!paths.is_empty()).then_some(PptxCustomGeom { paths })
}

/// The members of a shape tree, in document order.
pub(crate) fn direct_child_blocks(xml: &str) -> Vec<(&str, &str)> {
    let mut members = children(xml);
    members.retain(|(name, _)| {
        matches!(
            *name,
            "sp" | "grpSp" | "cxnSp" | "graphicFrame" | "pic" | "AlternateContent"
        )
    });
    members
}

/// Unwraps `<mc:AlternateContent>` to `<mc:Choice>` (if non-empty) or `<mc:Fallback>`, avoiding duplicates (#510).
#[must_use]
pub(crate) fn unwrap_alternate_content_body(ac_xml: &str) -> &str {
    let inner = split_block(ac_xml).1;
    if let Some(choice) = find_tag_blocks(inner, "Choice").into_iter().next() {
        let cb = split_block(choice).1;
        if !cb.trim().is_empty() {
            return cb;
        }
    }
    if let Some(fb) = find_tag_blocks(inner, "Fallback").into_iter().next() {
        return split_block(fb).1;
    }
    ""
}
