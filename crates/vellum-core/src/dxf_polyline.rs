//! Legacy DXF `POLYLINE`..`VERTEX`..`SEQEND` builder supporting spline-fit frame filtering,
//! polygon meshes, and polyface meshes (#1650).

use std::collections::BTreeSet;

use crate::dxf_stream::{DxfPoint, DxfStreamEntity};
use crate::dxf_types::parse_true_color;

const MAX_MESH_VERTICES: usize = 65_536;
const MAX_POLYFACE_EDGES: usize = 65_536;

#[derive(Default, Clone, Copy)]
struct RawVertex {
    x: f64,
    y: f64,
    flags: i32,
    face: [i32; 4],
}

#[derive(Default)]
pub(crate) struct PolylineBuilder {
    pub active: bool,
    layer: String,
    color_index: Option<i32>,
    true_color: Option<u32>,
    flags: i32,
    m_count: usize,
    n_count: usize,
    in_vertex: bool,
    cur_vertex: RawVertex,
    vertices: Vec<RawVertex>,
}

impl PolylineBuilder {
    pub fn start(&mut self) {
        self.active = true;
        self.layer.clear();
        self.layer.push('0');
        self.color_index = None;
        self.true_color = None;
        self.flags = 0;
        self.m_count = 0;
        self.n_count = 0;
        self.in_vertex = false;
        self.cur_vertex = RawVertex::default();
        self.vertices.clear();
    }

    pub fn begin_vertex(&mut self) {
        self.finish_vertex();
        self.in_vertex = true;
        self.cur_vertex = RawVertex::default();
    }

    fn finish_vertex(&mut self) {
        if !self.in_vertex {
            return;
        }
        self.in_vertex = false;
        let is_polyface = (self.flags & 64) != 0;
        if !is_polyface && (self.cur_vertex.flags & 16) != 0 {
            return;
        }
        if self.vertices.len() < MAX_MESH_VERTICES * 2 {
            self.vertices.push(self.cur_vertex);
        }
    }

    pub fn apply_pair(&mut self, code: i32, val: &str) {
        if self.in_vertex {
            let Ok(num) = val.parse::<f64>() else { return };
            if !num.is_finite() {
                return;
            }
            #[allow(clippy::cast_possible_truncation)]
            match code {
                10 => self.cur_vertex.x = num,
                20 => self.cur_vertex.y = num,
                70 => self.cur_vertex.flags = num.trunc() as i32,
                71 => self.cur_vertex.face[0] = num.trunc() as i32,
                72 => self.cur_vertex.face[1] = num.trunc() as i32,
                73 => self.cur_vertex.face[2] = num.trunc() as i32,
                74 => self.cur_vertex.face[3] = num.trunc() as i32,
                _ => {}
            }
            return;
        }
        match code {
            8 => {
                self.layer.clear();
                self.layer.push_str(if val.is_empty() { "0" } else { val });
            }
            62 => self.color_index = val.parse::<i32>().ok(),
            420 => {
                if let Some(tc) = parse_true_color(val) {
                    self.true_color = Some(tc);
                }
            }
            70 => self.flags = val.parse::<i32>().unwrap_or(self.flags),
            71 => self.m_count = val.parse::<usize>().unwrap_or(self.m_count),
            72 => self.n_count = val.parse::<usize>().unwrap_or(self.n_count),
            _ => {}
        }
    }

    pub fn flush(&mut self, warnings: &mut Vec<String>) -> Vec<DxfStreamEntity> {
        if !self.active {
            return Vec::new();
        }
        self.finish_vertex();
        self.active = false;
        let layer = std::mem::take(&mut self.layer);
        let color_index = self.color_index;
        let true_color = self.true_color;
        let is_polyface = (self.flags & 64) != 0;
        let is_polygon_mesh = !is_polyface && (self.flags & 16) != 0;
        if is_polyface {
            return build_polyface(&self.vertices, &layer, color_index, true_color, warnings);
        }
        if is_polygon_mesh {
            return build_polygon_mesh(
                self.flags,
                self.m_count,
                self.n_count,
                &self.vertices,
                &layer,
                color_index,
                true_color,
                warnings,
            );
        }
        if self.vertices.len() < 2 {
            return Vec::new();
        }
        vec![DxfStreamEntity::LwPolyline {
            layer,
            color_index,
            true_color,
            points: self
                .vertices
                .iter()
                .map(|v| DxfPoint { x: v.x, y: v.y })
                .collect(),
            closed: (self.flags & 1) != 0,
        }]
    }
}

#[allow(clippy::too_many_arguments)]
fn build_polygon_mesh(
    flags: i32,
    m_count: usize,
    n_count: usize,
    vertices: &[RawVertex],
    layer: &str,
    color_index: Option<i32>,
    true_color: Option<u32>,
    warnings: &mut Vec<String>,
) -> Vec<DxfStreamEntity> {
    let expected = m_count.saturating_mul(n_count);
    if m_count < 1 || n_count < 1 || expected > MAX_MESH_VERTICES || vertices.len() < expected {
        warnings.push(format!(
            "Unsupported DXF polygon mesh POLYLINE omitted ({m_count}x{n_count}, {} vertices).",
            vertices.len()
        ));
        return Vec::new();
    }
    let closed_m = (flags & 1) != 0;
    let closed_n = (flags & 32) != 0;
    let mut out = Vec::with_capacity(m_count + n_count);
    for m in 0..m_count {
        let row: Vec<DxfPoint> = (0..n_count)
            .map(|n| {
                let v = vertices[m * n_count + n];
                DxfPoint { x: v.x, y: v.y }
            })
            .collect();
        if row.len() >= 2 {
            out.push(DxfStreamEntity::LwPolyline {
                layer: layer.to_string(),
                color_index,
                true_color,
                points: row,
                closed: closed_n,
            });
        }
    }
    for n in 0..n_count {
        let col: Vec<DxfPoint> = (0..m_count)
            .map(|m| {
                let v = vertices[m * n_count + n];
                DxfPoint { x: v.x, y: v.y }
            })
            .collect();
        if col.len() >= 2 {
            out.push(DxfStreamEntity::LwPolyline {
                layer: layer.to_string(),
                color_index,
                true_color,
                points: col,
                closed: closed_m,
            });
        }
    }
    out
}

fn build_polyface(
    vertices: &[RawVertex],
    layer: &str,
    color_index: Option<i32>,
    true_color: Option<u32>,
    warnings: &mut Vec<String>,
) -> Vec<DxfStreamEntity> {
    let mut coords: Vec<DxfPoint> = Vec::new();
    let mut faces: Vec<[i32; 4]> = Vec::new();
    for v in vertices {
        let is_pf = (v.flags & 128) != 0;
        let is_coord = (v.flags & 64) != 0;
        if is_pf && !is_coord {
            faces.push(v.face);
        } else if coords.len() < MAX_MESH_VERTICES {
            coords.push(DxfPoint { x: v.x, y: v.y });
        }
    }
    let mut seen: BTreeSet<(usize, usize)> = BTreeSet::new();
    let mut out = Vec::new();
    'outer: for face in &faces {
        let idx: Vec<i32> = face.iter().copied().filter(|&x| x != 0).collect();
        if idx.len() < 2 {
            continue;
        }
        for i in 0..idx.len() {
            let start = idx[i];
            if start < 0 {
                continue;
            }
            let end = idx[(i + 1) % idx.len()];
            let i1 = start.unsigned_abs() as usize;
            let i2 = end.unsigned_abs() as usize;
            if i1 == 0 || i2 == 0 || i1 == i2 {
                continue;
            }
            let (Some(a), Some(b)) = (coords.get(i1 - 1), coords.get(i2 - 1)) else {
                continue;
            };
            let key = if i1 < i2 { (i1, i2) } else { (i2, i1) };
            if !seen.insert(key) {
                continue;
            }
            if out.len() >= MAX_POLYFACE_EDGES {
                warnings.push(format!(
                    "DXF polyface mesh edges capped at {MAX_POLYFACE_EDGES}."
                ));
                break 'outer;
            }
            out.push(DxfStreamEntity::Line {
                layer: layer.to_string(),
                color_index,
                true_color,
                x1: a.x,
                y1: a.y,
                x2: b.x,
                y2: b.y,
            });
        }
    }
    if out.is_empty() && !vertices.is_empty() {
        warnings.push(format!(
            "Unsupported DXF polyface mesh POLYLINE omitted ({} vertices, {} faces).",
            coords.len(),
            faces.len()
        ));
    }
    out
}
