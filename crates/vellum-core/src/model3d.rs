//! Pure-Rust 3D mesh store, parsers, section-plane clipping, and software Z-buffer rasterizer (#3931-#3938).

pub mod clip;
pub mod gltf;
pub mod gltf_accessors;
pub mod gltf_material;
pub mod gltf_prim;
pub mod gltf_scene;
pub mod gltf_sparse;
pub mod obj;
pub mod raster;
pub mod stl;
pub mod store;
pub mod stream;
pub mod triangulate;

pub use clip::clip_mesh_by_plane;
pub use gltf::{
    GLTF_GEOMETRY_WARNING, GLTF_IMAGES_WARNING, GLTF_UNSUPPORTED_MATERIAL_WARNING, is_glb_magic,
    parse_glb_mesh, parse_gltf_json_mesh,
};
pub use obj::parse_obj_mesh;
pub use raster::{RasterScratch, rasterize_mesh_into};
pub use stl::parse_stl_mesh;
pub use store::Model3dStore;
pub use stream::StlStreamDecimator;
pub use triangulate::triangulate_polygon_3d;

pub const MAX_RASTER_PIXELS: usize = 5_000_000;
pub const HARD_MAX_RASTER_PIXELS: usize = 16_777_216;
pub const DEFAULT_MAX_FACES: usize = 50_000;
pub const DEFAULT_MAX_PIXEL_STEPS: u64 = 12_000_000;
pub const MAX_3D_BYTES: usize = 50 * 1024 * 1024;
pub const MAX_3D_VERTICES: usize = 2_000_000;
pub const MAX_3D_FACES: usize = 4_000_000;
pub const MAX_OBJ_FACE_VERTICES: usize = 1_024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Model3dLimits {
    pub max_bytes: usize,
    pub max_vertices: usize,
    pub max_faces: usize,
    pub max_obj_face_vertices: usize,
}

impl Default for Model3dLimits {
    fn default() -> Self {
        Self {
            max_bytes: MAX_3D_BYTES,
            max_vertices: MAX_3D_VERTICES,
            max_faces: MAX_3D_FACES,
            max_obj_face_vertices: MAX_OBJ_FACE_VERTICES,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Model3dErrorKind {
    DocumentOpenFailed,
    GltfResourceMissing,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Model3dError {
    pub kind: Model3dErrorKind,
    pub message: String,
}

impl Model3dError {
    #[must_use]
    pub fn open_failed(message: impl Into<String>) -> Self {
        Self {
            kind: Model3dErrorKind::DocumentOpenFailed,
            message: message.into(),
        }
    }

    #[must_use]
    pub fn resource_missing(message: impl Into<String>) -> Self {
        Self {
            kind: Model3dErrorKind::GltfResourceMissing,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for Model3dError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for Model3dError {}

#[derive(Debug, Clone)]
pub struct ParsedMesh3d {
    pub mesh: Mesh3dData,
    pub warnings: Vec<String>,
}

/// Validates 3D mesh byte size, vertex count, and face count bounds (#907, #1301).
pub fn assert_3d_limits(
    byte_len: usize,
    vert_count: usize,
    face_count: usize,
    limits: Model3dLimits,
) -> Result<(), Model3dError> {
    if byte_len > limits.max_bytes {
        return Err(Model3dError::open_failed(format!(
            "3D model size ({byte_len} bytes) exceeds limit ({}).",
            limits.max_bytes
        )));
    }
    if vert_count > limits.max_vertices {
        return Err(Model3dError::open_failed(format!(
            "3D model vertex count ({vert_count}) exceeds limit ({}).",
            limits.max_vertices
        )));
    }
    if face_count > limits.max_faces {
        return Err(Model3dError::open_failed(format!(
            "3D model face count ({face_count}) exceeds limit ({}).",
            limits.max_faces
        )));
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClipAxis {
    X,
    Y,
    Z,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeepSide {
    Positive,
    Negative,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ClipPlane3d {
    pub axis: ClipAxis,
    pub position: f64,
    pub keep_side: KeepSide,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FallbackReason {
    Faces,
    PixelSteps,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RenderBudget {
    pub max_faces: usize,
    pub max_pixel_steps: u64,
}

impl Default for RenderBudget {
    fn default() -> Self {
        Self {
            max_faces: DEFAULT_MAX_FACES,
            max_pixel_steps: DEFAULT_MAX_PIXEL_STEPS,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RenderStats {
    pub raster_width: u32,
    pub raster_height: u32,
    pub faces_processed: u32,
    pub pixel_steps: u64,
    pub simplified: bool,
    pub fallback_reason: Option<FallbackReason>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RasterSize {
    pub width: u32,
    pub height: u32,
    pub capped: bool,
}

/// Flat indexed triangle mesh matching `Mesh3d` geometry and optional per-face sRGB colors.
#[derive(Debug, Clone)]
pub struct Mesh3dData {
    pub positions: Vec<f32>,
    pub indices: Vec<u32>,
    pub face_colors: Option<Vec<Option<[u8; 3]>>>,
    pub center: [f64; 3],
    pub radius: f64,
}

impl Mesh3dData {
    /// Validates vertex/index/color buffers and bounding sphere invariants.
    pub fn validate(&self) -> Result<(), &'static str> {
        if !self.positions.len().is_multiple_of(3) {
            return Err("positions length must be a multiple of 3");
        }
        if !self.indices.len().is_multiple_of(3) {
            return Err("indices length must be a multiple of 3");
        }
        let vert_count = self.positions.len() / 3;
        let face_count = self.indices.len() / 3;
        if vert_count > MAX_3D_VERTICES {
            return Err("vertex count exceeds limit");
        }
        if face_count > MAX_3D_FACES {
            return Err("face count exceeds limit");
        }
        if let Some(colors) = &self.face_colors
            && colors.len() != face_count
        {
            return Err("face_colors length must match face count");
        }
        let vert_count_u32 = u32::try_from(vert_count).map_err(|_| "vertex count overflow")?;
        if self.indices.iter().any(|&idx| idx >= vert_count_u32) {
            return Err("triangle index out of range");
        }
        if !self.radius.is_finite() || self.radius <= 0.0 {
            return Err("mesh radius must be finite and positive");
        }
        if !self.center.iter().all(|v| v.is_finite()) {
            return Err("mesh center must be finite");
        }
        Ok(())
    }

    #[must_use]
    pub fn vertex_count(&self) -> usize {
        self.positions.len() / 3
    }

    #[must_use]
    pub fn face_count(&self) -> usize {
        self.indices.len() / 3
    }

    #[must_use]
    pub fn vertex(&self, idx: usize) -> [f64; 3] {
        let base = idx * 3;
        [
            f64::from(self.positions[base]),
            f64::from(self.positions[base + 1]),
            f64::from(self.positions[base + 2]),
        ]
    }
}

/// Computes bounding-sphere center and radius matching TS `buildMeshBounds`.
#[must_use]
pub fn compute_bounds(positions: &[f32]) -> ([f64; 3], f64) {
    let vert_count = positions.len() / 3;
    if vert_count == 0 {
        return ([0.0, 0.0, 0.0], 1.0);
    }
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut min_z = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut max_z = f64::NEG_INFINITY;
    for chunk in positions.as_chunks::<3>().0 {
        let x = f64::from(chunk[0]);
        let y = f64::from(chunk[1]);
        let z = f64::from(chunk[2]);
        min_x = min_x.min(x);
        max_x = max_x.max(x);
        min_y = min_y.min(y);
        max_y = max_y.max(y);
        min_z = min_z.min(z);
        max_z = max_z.max(z);
    }
    let center = [
        f64::midpoint(min_x, max_x),
        f64::midpoint(min_y, max_y),
        f64::midpoint(min_z, max_z),
    ];
    let mut radius = 1e-6_f64;
    for chunk in positions.as_chunks::<3>().0 {
        let dx = f64::from(chunk[0]) - center[0];
        let dy = f64::from(chunk[1]) - center[1];
        let dz = f64::from(chunk[2]) - center[2];
        let dist = (dx * dx + dy * dy + dz * dz).sqrt();
        if dist > radius {
            radius = dist;
        }
    }
    (center, radius)
}

/// Computes DPR/zoom-scaled internal raster dimensions capped at `max_pixels` (#1713).
#[must_use]
#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_precision_loss
)]
pub fn compute_raster_size(
    base_w: u32,
    base_h: u32,
    scale: f64,
    dpr: f64,
    max_pixels: usize,
) -> RasterSize {
    let safe_scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let safe_dpr = if dpr.is_finite() && dpr > 0.0 {
        dpr
    } else {
        1.0
    };
    let safe_max = if max_pixels >= 1 {
        max_pixels
    } else {
        MAX_RASTER_PIXELS
    };
    let raw_w = ((f64::from(base_w) * safe_scale * safe_dpr).round() as usize).max(1);
    let raw_h = ((f64::from(base_h) * safe_scale * safe_dpr).round() as usize).max(1);
    if raw_w.saturating_mul(raw_h) <= safe_max {
        return RasterSize {
            width: raw_w.min(u32::MAX as usize) as u32,
            height: raw_h.min(u32::MAX as usize) as u32,
            capped: false,
        };
    }
    let factor = (safe_max as f64 / (raw_w as f64 * raw_h as f64)).sqrt();
    let mut width = ((raw_w as f64 * factor).floor() as usize).max(1);
    let mut height = ((raw_h as f64 * factor).floor() as usize).max(1);
    while width.saturating_mul(height) > safe_max && (width > 1 || height > 1) {
        if width >= height {
            width -= 1;
        } else {
            height -= 1;
        }
    }
    RasterSize {
        width: width.min(u32::MAX as usize) as u32,
        height: height.min(u32::MAX as usize) as u32,
        capped: true,
    }
}

/// Dispatches 3D bytes to GLB, glTF JSON, STL, or OBJ parser and rejects empty meshes.
pub fn parse_model3d_bytes(
    bytes: &[u8],
    file_name: &str,
    mime_type: &str,
    limits: Model3dLimits,
) -> Result<ParsedMesh3d, Model3dError> {
    assert_3d_limits(bytes.len(), 0, 0, limits)?;
    let ext = std::path::Path::new(file_name).extension();
    let lower_mime = mime_type.to_ascii_lowercase();
    let is_ext = |target: &str| ext.is_some_and(|e| e.eq_ignore_ascii_case(target));
    let parsed = if is_ext("glb") || lower_mime == "model/gltf-binary" || is_glb_magic(bytes) {
        parse_glb_mesh(bytes, limits)?
    } else if is_ext("gltf") || lower_mime == "model/gltf+json" {
        parse_gltf_json_mesh::<std::collections::hash_map::RandomState>(bytes, None, limits)?
    } else if is_ext("stl") || lower_mime == "model/stl" {
        ParsedMesh3d {
            mesh: parse_stl_mesh(bytes, limits)?,
            warnings: Vec::new(),
        }
    } else {
        ParsedMesh3d {
            mesh: parse_obj_mesh(bytes, limits)?,
            warnings: Vec::new(),
        }
    };
    if parsed.mesh.face_count() == 0 {
        return Err(Model3dError::open_failed(format!(
            "3D model \"{file_name}\" contains no renderable faces."
        )));
    }
    Ok(parsed)
}

/// Rotates a 3D point around `center` by yaw (Y-axis) and pitch (X-axis) in radians.
#[must_use]
pub fn rotate_point_3d(p: [f64; 3], center: [f64; 3], yaw: f64, pitch: f64) -> [f64; 3] {
    let x = p[0] - center[0];
    let y = p[1] - center[1];
    let z = p[2] - center[2];
    let cy = yaw.cos();
    let sy = yaw.sin();
    let x1 = x * cy + z * sy;
    let z1 = -x * sy + z * cy;
    let cp = pitch.cos();
    let sp = pitch.sin();
    [x1, y * cp - z1 * sp, y * sp + z1 * cp]
}
