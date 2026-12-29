//! DOCX table border resolution (`insideH`/`insideV`, explicit `none`/`nil`) and `tblpPr` (#1463, #1584, #1706).

use crate::docx::styles::{normalize_hex, twips_pt, w_attr};
use crate::docx::table_types::{
    DocxCellMargins, DocxTableBorderSide, DocxTableBorders, DocxTableFloatProps,
};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;

#[derive(Debug, Clone, Default)]
pub(crate) struct RawTableBorders {
    pub top: Option<DocxTableBorderSide>,
    pub bottom: Option<DocxTableBorderSide>,
    pub left: Option<DocxTableBorderSide>,
    pub right: Option<DocxTableBorderSide>,
    pub inside_h: Option<DocxTableBorderSide>,
    pub inside_v: Option<DocxTableBorderSide>,
}

fn parse_side(blk: &str) -> Option<DocxTableBorderSide> {
    let attrs = split_block(blk).0;
    let val = w_attr(attrs, "val")?;
    if matches!(val, "none" | "nil") {
        return Some(DocxTableBorderSide {
            style: val.to_string(),
            color: "#111827".to_string(),
            size_pt: 0.0,
        });
    }
    let size_pt = w_attr(attrs, "sz")
        .and_then(|s| s.parse::<f64>().ok())
        .map_or(0.5, |v| (v / 8.0).max(0.25));
    let color = w_attr(attrs, "color")
        .and_then(normalize_hex)
        .unwrap_or_else(|| "#111827".to_string());
    Some(DocxTableBorderSide {
        style: val.to_string(),
        color,
        size_pt,
    })
}

pub(crate) fn parse_raw_borders(parent_body: &str, tag: &str) -> Option<RawTableBorders> {
    let bdr = find_tag_blocks(parent_body, tag).into_iter().next()?;
    let body = split_block(bdr).1;
    let side = |t: &str| {
        find_tag_blocks(body, t)
            .into_iter()
            .next()
            .and_then(parse_side)
    };
    let raw = RawTableBorders {
        top: side("top"),
        bottom: side("bottom"),
        left: side("left").or_else(|| side("start")),
        right: side("right").or_else(|| side("end")),
        inside_h: side("insideH"),
        inside_v: side("insideV"),
    };
    Some(raw)
}

pub(crate) fn raw_to_table_borders(raw: Option<&RawTableBorders>) -> Option<DocxTableBorders> {
    let r = raw?;
    let b = DocxTableBorders {
        top: r.top.clone(),
        bottom: r.bottom.clone(),
        left: r.left.clone(),
        right: r.right.clone(),
    };
    (b.top.is_some() || b.bottom.is_some() || b.left.is_some() || b.right.is_some()).then_some(b)
}

#[allow(clippy::fn_params_excessive_bools)]
pub(crate) fn resolve_cell_borders(
    cell_raw: Option<&RawTableBorders>,
    tbl_raw: Option<&RawTableBorders>,
    is_top: bool,
    is_bottom: bool,
    is_left: bool,
    is_right: bool,
) -> Option<DocxTableBorders> {
    let pick =
        |direct: Option<&DocxTableBorderSide>,
         outer: Option<&DocxTableBorderSide>,
         inside: Option<&DocxTableBorderSide>,
         is_edge: bool| { direct.or(if is_edge { outer } else { inside }).cloned() };
    let b = DocxTableBorders {
        top: pick(
            cell_raw.and_then(|c| c.top.as_ref()),
            tbl_raw.and_then(|t| t.top.as_ref()),
            tbl_raw.and_then(|t| t.inside_h.as_ref()),
            is_top,
        ),
        bottom: pick(
            cell_raw.and_then(|c| c.bottom.as_ref()),
            tbl_raw.and_then(|t| t.bottom.as_ref()),
            tbl_raw.and_then(|t| t.inside_h.as_ref()),
            is_bottom,
        ),
        left: pick(
            cell_raw.and_then(|c| c.left.as_ref()),
            tbl_raw.and_then(|t| t.left.as_ref()),
            tbl_raw.and_then(|t| t.inside_v.as_ref()),
            is_left,
        ),
        right: pick(
            cell_raw.and_then(|c| c.right.as_ref()),
            tbl_raw.and_then(|t| t.right.as_ref()),
            tbl_raw.and_then(|t| t.inside_v.as_ref()),
            is_right,
        ),
    };
    (b.top.is_some() || b.bottom.is_some() || b.left.is_some() || b.right.is_some()).then_some(b)
}

pub(crate) fn parse_margins(parent_body: &str, tag: &str) -> Option<DocxCellMargins> {
    let blk = find_tag_blocks(parent_body, tag).into_iter().next()?;
    let body = split_block(blk).1;
    let side = |t: &str| {
        find_tag_blocks(body, t)
            .into_iter()
            .next()
            .and_then(|b| twips_pt(split_block(b).0, "w"))
    };
    let m = DocxCellMargins {
        top: side("top"),
        bottom: side("bottom"),
        left: side("left").or_else(|| side("start")),
        right: side("right").or_else(|| side("end")),
    };
    (m.top.is_some() || m.bottom.is_some() || m.left.is_some() || m.right.is_some()).then_some(m)
}

/// Returns direct child XML elements matching `local_name` without descending into nested tables.
pub(crate) fn direct_children<'a>(xml: &'a str, local_name: &str) -> Vec<&'a str> {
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
        let full = head
            .split(|c: char| c.is_ascii_whitespace() || c == '/')
            .next()
            .unwrap_or("");
        let local = full.rsplit(':').next().unwrap_or(full);
        if head.ends_with('/') {
            if local == local_name {
                out.push(&xml[start..=start + gt]);
            }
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
        if local == local_name {
            out.push(&xml[start..end]);
        }
        cursor = end;
    }
    out
}

pub(crate) fn parse_table_float_props(tbl_pr: &str) -> Option<DocxTableFloatProps> {
    let blk = find_tag_blocks(tbl_pr, "tblpPr").into_iter().next()?;
    let a = split_block(blk).0;
    Some(DocxTableFloatProps {
        x_pt: twips_pt(a, "tblpX").unwrap_or(0.0),
        y_pt: twips_pt(a, "tblpY").unwrap_or(0.0),
        horz_anchor: w_attr(a, "horzAnchor").map(str::to_string),
        vert_anchor: w_attr(a, "vertAnchor").map(str::to_string),
    })
}
