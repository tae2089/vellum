//! PPTX custom geometry, paragraphs, and XML child-block helpers (#3883).

use crate::pptx::shapes::BoxPt;
use crate::pptx::theme::{PptxThemeColors, resolve_drawing_color, split_block};
use crate::pptx::types::{PptxCustomGeom, PptxCustomPath, PptxPathCommand};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::find_attr;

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

pub(crate) fn parse_stroke(
    sp_pr_body: &str,
    theme: &PptxThemeColors,
) -> (Option<String>, Option<f64>, Option<String>, Option<String>) {
    let Some(ln_blk) = find_tag_blocks(sp_pr_body, "ln").into_iter().next() else {
        return (None, None, None, None);
    };
    let (ln_attrs, ln_body) = split_block(ln_blk);
    let width = parse_emu_pt(ln_attrs, "w");
    let color = resolve_drawing_color(ln_body, theme);
    let end_type = |tag: &str| {
        find_tag_blocks(ln_body, tag)
            .into_iter()
            .next()
            .and_then(|b| find_attr(split_block(b).0, "type"))
            .filter(|t| *t != "none")
            .map(str::to_string)
    };
    (color, width, end_type("headEnd"), end_type("tailEnd"))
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
        while let Some(rel) = body[cursor..].find("<a:") {
            let start = cursor + rel;
            let Some(gt) = body[start..].find('>') else {
                break;
            };
            let tag_end = start + gt;
            let tag = &body[start + 3..tag_end];
            let name = tag
                .split(|c: char| c.is_ascii_whitespace() || c == '/')
                .next()
                .unwrap_or("");
            let is_self = tag.ends_with('/');
            let close = format!("</a:{name}>");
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
        paths.push(PptxCustomPath { w, h, commands });
    }
    (!paths.is_empty()).then_some(PptxCustomGeom { paths })
}

pub(crate) fn direct_child_blocks(xml: &str) -> Vec<(&'static str, &str)> {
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
        if xml[start..].starts_with("<!--") {
            cursor = xml[start..]
                .find("-->")
                .map_or(xml.len(), |g| start + g + 3);
            continue;
        }
        let Some(gt) = xml[start..].find('>') else {
            break;
        };
        let head = &xml[start + 1..start + gt];
        let full_name = head
            .split(|c: char| c.is_ascii_whitespace() || c == '/')
            .next()
            .unwrap_or("");
        let local = full_name.rsplit(':').next().unwrap_or(full_name);
        if head.ends_with('/') {
            cursor = start + gt + 1;
            continue;
        }
        let open_pat = format!("<{full_name}");
        let close_pat = format!("</{full_name}>");
        let mut depth = 1usize;
        let mut scan = start + gt + 1;
        let mut end = xml.len();
        while depth > 0 && scan < xml.len() {
            let next_open = xml[scan..].find(&open_pat).map(|i| scan + i);
            let next_close = xml[scan..].find(&close_pat).map(|i| scan + i);
            match (next_open, next_close) {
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
            "sp" => Some("sp"),
            "grpSp" => Some("grpSp"),
            "cxnSp" => Some("cxnSp"),
            _ => None,
        };
        if let Some(k) = kind {
            out.push((k, &xml[start..end]));
        }
        cursor = end;
    }
    out
}
