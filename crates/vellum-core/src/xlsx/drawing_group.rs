//! Groups of a worksheet drawing: inherited visibility and the place of each member (#1691, #2827).

use std::collections::HashSet;

use crate::xlsx::drawing_anchor::{
    AnchorGeom, DEFAULT_COL_PX, DEFAULT_ROW_PX, find_tag_blocks, tags,
};
use crate::xlsx::smartart::split_block;
use crate::xml_stream::{find_attr, local_name};

/// Where the hidden shapes, pictures and groups of an anchor start, members of hidden groups too.
pub(crate) fn hidden_starts(xml: &str) -> HashSet<usize> {
    let mut hidden = HashSet::new();
    if !xml.contains("hidden") {
        return hidden;
    }
    let mut stack: Vec<(&str, usize)> = Vec::new();
    for (start, tag) in tags(xml) {
        let kind = local_name(tag.name);
        let parent = stack.last().copied();
        if kind == "cNvPr"
            && !tag.closing
            && let Some((_, owner)) = parent
            && matches!(find_attr(tag.attrs, "hidden"), Some("1" | "true"))
        {
            hidden.insert(owner);
        }
        if !matches!(kind, "sp" | "pic" | "grpSp") {
            continue;
        }
        if tag.closing {
            if parent.is_some_and(|(open, _)| open == kind) {
                stack.pop();
            }
        } else if !tag.self_closing {
            if parent.is_some_and(|(_, owner)| hidden.contains(&owner)) {
                hidden.insert(start);
            }
            stack.push((kind, start));
        }
    }
    hidden
}

fn point(xml: &str, tag: &str, names: [&str; 2]) -> Option<(f64, f64)> {
    let block = find_tag_blocks(xml, tag).into_iter().next()?;
    let attrs = split_block(block).0;
    let read = |name: &str| {
        find_attr(attrs, name)
            .and_then(|raw| raw.parse::<f64>().ok())
            .filter(|v| v.is_finite())
            .unwrap_or(0.0)
    };
    Some((read(names[0]), read(names[1])))
}

/// The coordinates a group gives its members, and how many members share it.
pub(crate) struct Group {
    offset: (f64, f64),
    extent: (f64, f64),
    count: usize,
}

#[allow(clippy::cast_possible_truncation)]
fn pixels(value: f64) -> i64 {
    (value + 0.5).floor() as i64
}

#[allow(clippy::cast_precision_loss)]
fn as_f64(value: i64) -> f64 {
    value as f64
}

impl Group {
    pub(crate) fn read(group: &str, count: usize) -> Self {
        let props = find_tag_blocks(group, "grpSpPr")
            .into_iter()
            .next()
            .unwrap_or("");
        Self {
            offset: point(props, "chOff", ["x", "y"]).unwrap_or_default(),
            extent: point(props, "chExt", ["cx", "cy"]).unwrap_or_default(),
            count,
        }
    }

    fn placed(&self, parent: &AnchorGeom, member: &str, size: (f64, f64)) -> Option<AnchorGeom> {
        let (x, y) = point(member, "off", ["x", "y"])?;
        let (w, h) = point(member, "ext", ["cx", "cy"])?;
        if self.extent.0 <= 0.0 || self.extent.1 <= 0.0 || w <= 0.0 || h <= 0.0 {
            return None;
        }
        let dx = pixels((x - self.offset.0) / self.extent.0 * size.0);
        let dy = pixels((y - self.offset.1) / self.extent.1 * size.1);
        Some(AnchorGeom {
            from_col_off_px: Some(parent.from_col_off_px.unwrap_or(0) + dx),
            from_row_off_px: Some(parent.from_row_off_px.unwrap_or(0) + dy),
            to_col_off_px: None,
            to_row_off_px: None,
            abs_x: parent.abs_x.map(|v| v + dx),
            abs_y: parent.abs_y.map(|v| v + dy),
            width_px: Some(pixels((w / self.extent.0 * size.0).max(16.0))),
            height_px: Some(pixels((h / self.extent.1 * size.1).max(16.0))),
            ..parent.clone()
        })
    }

    /// The place of one member; members without coordinates stand side by side.
    #[allow(clippy::cast_precision_loss)]
    pub(crate) fn member(&self, parent: &AnchorGeom, member: &str, index: usize) -> AnchorGeom {
        let cells = |from: i64, to: i64| as_f64(to - from + 1);
        let width = parent.width_px.map_or_else(
            || (cells(parent.from_col, parent.to_col) * DEFAULT_COL_PX).max(80.0),
            as_f64,
        );
        let height = parent.height_px.map_or_else(
            || (cells(parent.from_row, parent.to_row) * DEFAULT_ROW_PX).max(40.0),
            as_f64,
        );
        self.placed(parent, member, (width, height))
            .unwrap_or_else(|| {
                let slot = pixels(width / self.count.max(1) as f64).max(24);
                let shift = i64::try_from(index).unwrap_or(0) * slot;
                AnchorGeom {
                    from_col_off_px: Some(parent.from_col_off_px.unwrap_or(0) + shift),
                    width_px: Some(slot),
                    height_px: Some(pixels(height)),
                    ..parent.clone()
                }
            })
    }
}
