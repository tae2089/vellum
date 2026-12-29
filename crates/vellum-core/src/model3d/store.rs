//! Handle-based 3D mesh store keeping flat geometry and reusable raster scratch buffers.

use std::collections::HashMap;

use crate::model3d::raster::{RasterScratch, rasterize_mesh_into};
use crate::model3d::{ClipPlane3d, Mesh3dData, RenderBudget, RenderStats};

const MAX_LIVE_HANDLES: usize = 256;

#[derive(Debug)]
struct StoredModel {
    mesh: Mesh3dData,
    scratch: RasterScratch,
}

/// Manages uploaded 3D meshes by monotonic `u32` handle with bounded capacity.
#[derive(Debug, Default)]
pub struct Model3dStore {
    next_handle: u32,
    models: HashMap<u32, StoredModel>,
}

impl Model3dStore {
    #[must_use]
    pub fn new() -> Self {
        Self {
            next_handle: 1,
            models: HashMap::new(),
        }
    }

    #[must_use]
    pub fn len(&self) -> usize {
        self.models.len()
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.models.is_empty()
    }

    pub fn insert(&mut self, mesh: Mesh3dData) -> Result<u32, &'static str> {
        if self.models.len() >= MAX_LIVE_HANDLES {
            return Err("too many live 3D model handles");
        }
        mesh.validate()?;
        if self.next_handle == 0 {
            self.next_handle = 1;
        }
        let handle = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(1);
        if self.next_handle == 0 {
            self.next_handle = 1;
        }
        self.models.insert(
            handle,
            StoredModel {
                mesh,
                scratch: RasterScratch::default(),
            },
        );
        Ok(handle)
    }

    pub fn remove(&mut self, handle: u32) -> bool {
        self.models.remove(&handle).is_some()
    }

    #[allow(clippy::too_many_arguments)]
    pub fn render(
        &mut self,
        handle: u32,
        rw: u32,
        rh: u32,
        yaw: f64,
        pitch: f64,
        zoom: f64,
        clip: Option<ClipPlane3d>,
        budget: RenderBudget,
    ) -> Result<(RenderStats, Option<&[u8]>), &'static str> {
        let model = self
            .models
            .get_mut(&handle)
            .ok_or("unknown 3D model handle")?;
        let stats = rasterize_mesh_into(
            &model.mesh,
            &mut model.scratch,
            rw,
            rh,
            yaw,
            pitch,
            zoom,
            clip,
            budget,
        )?;
        let rgba = (!stats.simplified).then_some(model.scratch.pixels.as_slice());
        Ok((stats, rgba))
    }
}
