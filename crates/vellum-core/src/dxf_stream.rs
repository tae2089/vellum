//! Single-pass streaming DXF parser supporting `BLOCKS`/`INSERT`, `LINE`, `CIRCLE`, `ARC`,
//! `ELLIPSE`, `LWPOLYLINE`, `TEXT`/`MTEXT`, `SPLINE`, `HATCH`, and `colorIndex` (#1413).

use std::collections::{BTreeMap, BTreeSet};
use std::f64::consts::PI;

use crate::dxf_advanced::{DxfBlockDef, DxfInsertRef, RawDxfItem, expand_insert_items};
use crate::dxf_hatch::HatchBuilder;
use crate::dxf_spline::SplineBuilder;
pub use crate::dxf_types::{
    DxfPoint, DxfStreamDocument, DxfStreamEntity, DxfStreamError, MAX_DXF_ENTITIES,
};

const MAX_DXF_TEXT_BYTES: usize = 8_192 * 4;

#[derive(Default)]
struct EntityBuilder {
    kind: String,
    layer: String,
    color_index: Option<i32>,
    name: String,
    x1: f64,
    y1: f64,
    x2: f64,
    y2: f64,
    r: f64,
    sx: f64,
    sy: f64,
    has_sx: bool,
    has_sy: bool,
    col_count: usize,
    row_count: usize,
    col_spacing: f64,
    row_spacing: f64,
    start_deg: f64,
    end_deg: f64,
    height: f64,
    text: String,
    text_truncated_count: usize,
    closed: bool,
    points: Vec<DxfPoint>,
    pending_x: Option<f64>,
    spline: SplineBuilder,
    hatch: HatchBuilder,
}

impl EntityBuilder {
    fn reset(&mut self, kind: &str) {
        self.kind.clear();
        self.kind.push_str(kind);
        self.layer.clear();
        self.layer.push('0');
        self.color_index = None;
        self.name.clear();
        self.x1 = 0.0;
        self.y1 = 0.0;
        self.x2 = 0.0;
        self.y2 = 0.0;
        self.r = 0.0;
        self.sx = 1.0;
        self.sy = 1.0;
        self.has_sx = false;
        self.has_sy = false;
        self.col_count = 1;
        self.row_count = 1;
        self.col_spacing = 0.0;
        self.row_spacing = 0.0;
        self.start_deg = 0.0;
        self.end_deg = 360.0;
        self.height = 10.0;
        self.text.clear();
        self.text_truncated_count = 0;
        self.closed = false;
        self.points.clear();
        self.pending_x = None;
        if kind == "SPLINE" {
            self.spline.reset();
        } else if kind == "HATCH" {
            self.hatch.reset();
        }
    }

    fn apply_pair(&mut self, code: i32, val: &str) {
        if self.kind == "SPLINE" {
            self.spline.apply_pair(code, val);
            return;
        }
        if self.kind == "HATCH" {
            self.hatch.apply_pair(code, val);
            return;
        }
        match code {
            1 | 3 => {
                let rem = MAX_DXF_TEXT_BYTES.saturating_sub(self.text.len());
                if rem == 0 {
                    self.text_truncated_count += 1;
                } else if val.len() > rem {
                    let end = val.floor_char_boundary(rem);
                    self.text.push_str(&val[..end]);
                    self.text_truncated_count += 1;
                } else {
                    self.text.push_str(val);
                }
            }
            2 => self.name = val.to_string(),
            8 => {
                self.layer.clear();
                self.layer.push_str(if val.is_empty() { "0" } else { val });
            }
            62 => self.color_index = val.parse::<i32>().ok(),
            10 => self.apply_x1(val),
            20 => self.apply_y1(val),
            11 => self.x2 = val.parse().unwrap_or(self.x2),
            21 => self.y2 = val.parse().unwrap_or(self.y2),
            40 => {
                if let Ok(v) = val.parse::<f64>() {
                    if self.kind == "TEXT" || self.kind == "MTEXT" {
                        self.height = v;
                    } else {
                        self.r = v;
                    }
                }
            }
            41 => {
                if let Ok(v) = val.parse::<f64>() {
                    self.sx = v;
                    self.has_sx = true;
                }
            }
            42 => {
                if let Ok(v) = val.parse::<f64>() {
                    self.sy = v;
                    self.has_sy = true;
                }
            }
            44 => self.col_spacing = val.parse().unwrap_or(self.col_spacing),
            45 => self.row_spacing = val.parse().unwrap_or(self.row_spacing),
            50 => self.start_deg = val.parse().unwrap_or(self.start_deg),
            51 => self.end_deg = val.parse().unwrap_or(self.end_deg),
            70 => {
                if let Ok(flags) = val.parse::<usize>() {
                    if self.kind == "INSERT" {
                        self.col_count = flags.max(1);
                    } else {
                        self.closed = (flags & 1) != 0;
                    }
                }
            }
            71 if self.kind == "INSERT" => {
                self.row_count = val.parse::<usize>().unwrap_or(1).max(1);
            }
            _ => {}
        }
    }

    fn apply_x1(&mut self, val: &str) {
        if let Ok(v) = val.parse::<f64>() {
            if self.kind == "LWPOLYLINE" {
                self.pending_x = Some(v);
            } else {
                self.x1 = v;
            }
        }
    }

    fn apply_y1(&mut self, val: &str) {
        if let Ok(v) = val.parse::<f64>() {
            if self.kind == "LWPOLYLINE" {
                if let Some(x) = self.pending_x.take() {
                    self.points.push(DxfPoint { x, y: v });
                }
            } else {
                self.y1 = v;
            }
        }
    }

    fn flush(&mut self, warnings: &mut Vec<String>) -> Vec<RawDxfItem> {
        let kind = std::mem::take(&mut self.kind);
        let layer = std::mem::take(&mut self.layer);
        let color_index = self.color_index;
        let entity = match kind.as_str() {
            "SPLINE" => {
                return self
                    .spline
                    .flush(warnings)
                    .into_iter()
                    .map(RawDxfItem::Entity)
                    .collect();
            }
            "HATCH" => {
                let (items, hatch_warnings) = self.hatch.flush();
                warnings.extend(hatch_warnings);
                return items.into_iter().map(RawDxfItem::Entity).collect();
            }
            "LINE" => DxfStreamEntity::Line {
                layer,
                color_index,
                x1: self.x1,
                y1: self.y1,
                x2: self.x2,
                y2: self.y2,
            },
            "CIRCLE" => DxfStreamEntity::Circle {
                layer,
                color_index,
                cx: self.x1,
                cy: self.y1,
                r: self.r,
            },
            "ARC" => DxfStreamEntity::Arc {
                layer,
                color_index,
                cx: self.x1,
                cy: self.y1,
                r: self.r,
                start_deg: self.start_deg,
                end_deg: self.end_deg,
            },
            "ELLIPSE" if self.x2.hypot(self.y2) > 0.0 => DxfStreamEntity::Ellipse {
                layer,
                color_index,
                cx: self.x1,
                cy: self.y1,
                major_x: self.x2,
                major_y: self.y2,
                ratio: if self.r > 0.0 { self.r } else { 1.0 },
                start_param: if self.has_sx { self.sx } else { 0.0 },
                end_param: if self.has_sy { self.sy } else { PI * 2.0 },
            },
            "LWPOLYLINE" if !self.points.is_empty() => DxfStreamEntity::LwPolyline {
                layer,
                color_index,
                points: std::mem::take(&mut self.points),
                closed: self.closed,
            },
            "TEXT" | "MTEXT" if !self.text.is_empty() => {
                if self.text_truncated_count > 0 {
                    warnings.push(format!(
                        "DXF {kind} text exceeded maximum length and was truncated."
                    ));
                }
                DxfStreamEntity::Text {
                    layer,
                    color_index,
                    x: self.x1,
                    y: self.y1,
                    height: self.height,
                    text: std::mem::take(&mut self.text),
                }
            }
            "INSERT" if !self.name.is_empty() => {
                return vec![RawDxfItem::Insert(DxfInsertRef {
                    block_name: std::mem::take(&mut self.name),
                    layer,
                    x: self.x1,
                    y: self.y1,
                    scale_x: if self.has_sx { self.sx } else { 1.0 },
                    scale_y: if self.has_sy { self.sy } else { 1.0 },
                    rotation_deg: self.start_deg,
                    col_count: self.col_count,
                    row_count: self.row_count,
                    col_spacing: self.col_spacing,
                    row_spacing: self.row_spacing,
                })];
            }
            _ => return Vec::new(),
        };
        vec![RawDxfItem::Entity(entity)]
    }
}

#[derive(PartialEq, Eq)]
enum Section {
    None,
    Blocks,
    Entities,
}

fn push_flushed(
    builder: &mut EntityBuilder,
    section: &Section,
    cur_block: &mut Option<(String, DxfBlockDef)>,
    raw_entities: &mut Vec<RawDxfItem>,
    warnings: &mut Vec<String>,
) {
    let items = builder.flush(warnings);
    if items.is_empty() {
        return;
    }
    match section {
        Section::Blocks => {
            if let Some((_, def)) = cur_block.as_mut() {
                def.items.extend(items);
            }
        }
        Section::Entities => raw_entities.extend(items),
        Section::None => {}
    }
}

/// Streams DXF ASCII group-code pairs into typed CAD entities and sorted layer names,
/// expanding `BLOCKS`/`INSERT` references and tessellating `SPLINE` and `HATCH`.
pub fn parse_dxf_stream(input: &str) -> Result<DxfStreamDocument, DxfStreamError> {
    let mut lines = input.lines();
    let mut blocks: BTreeMap<String, DxfBlockDef> = BTreeMap::new();
    let mut raw_entities: Vec<RawDxfItem> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    let mut cur_block: Option<(String, DxfBlockDef)> = None;
    let mut in_block_header = false;
    let mut section = if !input.contains("ENTITIES") && !input.contains("BLOCKS") {
        Section::Entities
    } else {
        Section::None
    };
    let mut builder = EntityBuilder::default();

    while let Some(code_line) = lines.next() {
        let Some(val_line) = lines.next() else { break };
        let Ok(code) = code_line.trim().parse::<i32>() else {
            continue;
        };
        let val = val_line.trim();
        if code == 2 && section == Section::None {
            section = match val {
                "BLOCKS" => Section::Blocks,
                "ENTITIES" => Section::Entities,
                _ => Section::None,
            };
            continue;
        }
        if section == Section::None {
            continue;
        }
        if code == 0 {
            push_flushed(
                &mut builder,
                &section,
                &mut cur_block,
                &mut raw_entities,
                &mut warnings,
            );
            in_block_header = false;
            if val == "ENDSEC" || val == "EOF" {
                if let Some((name, def)) = cur_block.take() {
                    blocks.insert(name, def);
                }
                if val == "EOF" || section == Section::Entities {
                    break;
                }
                section = Section::None;
            } else if section == Section::Blocks && val == "BLOCK" {
                cur_block = Some((String::new(), DxfBlockDef::default()));
                in_block_header = true;
            } else if section == Section::Blocks && val == "ENDBLK" {
                if let Some((name, def)) = cur_block.take()
                    && !name.is_empty()
                {
                    blocks.insert(name, def);
                }
            } else {
                builder.reset(val);
            }
        } else if in_block_header {
            if let Some((name, def)) = cur_block.as_mut() {
                match code {
                    2 => *name = val.to_string(),
                    10 => def.base_x = val.parse().unwrap_or(def.base_x),
                    20 => def.base_y = val.parse().unwrap_or(def.base_y),
                    _ => {}
                }
            }
        } else if !builder.kind.is_empty() {
            builder.apply_pair(code, val);
        }
    }
    push_flushed(
        &mut builder,
        &section,
        &mut cur_block,
        &mut raw_entities,
        &mut warnings,
    );

    let (entities, truncated) = expand_insert_items(&raw_entities, &blocks, &mut warnings);
    let layer_set: BTreeSet<String> = entities.iter().map(|e| e.layer().to_string()).collect();
    Ok(DxfStreamDocument {
        entities,
        layers: layer_set.into_iter().collect(),
        truncated,
        warnings,
    })
}
