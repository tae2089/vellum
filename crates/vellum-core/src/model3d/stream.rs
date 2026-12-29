//! Chunked Binary STL streaming decimator for 1 GB+ meshes (#3974, #3993).

use super::{Mesh3dData, Model3dError, compute_bounds};

const TRIANGLE_RECORD_BYTES: usize = 50;
pub const DEFAULT_MAX_STREAM_STL_TRIANGLES: u32 = 1_000_000;

fn read_f32_le(bytes: &[u8], offset: usize) -> f32 {
    f32::from_le_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
    ])
}

/// Incrementally parses Binary STL triangle records (50 bytes each) across arbitrary chunk
/// boundaries using deterministic uniform-stride decimation so 1 GB+ STLs stay bounded in RAM.
#[derive(Debug)]
pub struct StlStreamDecimator {
    stride: u64,
    max_triangles: usize,
    seen_triangles: u64,
    kept_triangles: usize,
    positions: Vec<f32>,
    indices: Vec<u32>,
    tail: Vec<u8>,
}

impl StlStreamDecimator {
    #[must_use]
    pub fn new(declared_triangles: u32, max_triangles: u32) -> Self {
        let cap = if max_triangles == 0 {
            DEFAULT_MAX_STREAM_STL_TRIANGLES
        } else {
            max_triangles
        };
        let stride = u64::from(declared_triangles)
            .div_ceil(u64::from(cap))
            .max(1);
        let estimated = (u64::from(declared_triangles).div_ceil(stride)).min(u64::from(cap));
        let prealloc = usize::try_from(estimated).unwrap_or(0).min(250_000);
        Self {
            stride,
            max_triangles: cap as usize,
            seen_triangles: 0,
            kept_triangles: 0,
            positions: Vec::with_capacity(prealloc.saturating_mul(9)),
            indices: Vec::with_capacity(prealloc.saturating_mul(3)),
            tail: Vec::with_capacity(TRIANGLE_RECORD_BYTES),
        }
    }

    #[must_use]
    pub fn stride(&self) -> u64 {
        self.stride
    }

    #[must_use]
    pub fn kept_triangles(&self) -> usize {
        self.kept_triangles
    }

    fn push_record(&mut self, rec: &[u8]) {
        let index = self.seen_triangles;
        self.seen_triangles = self.seen_triangles.saturating_add(1);
        if !index.is_multiple_of(self.stride) || self.kept_triangles >= self.max_triangles {
            return;
        }
        let Ok(base) = u32::try_from(self.kept_triangles.saturating_mul(3)) else {
            return;
        };
        for v in 0..3 {
            let p = 12 + v * 12;
            self.positions.push(read_f32_le(rec, p));
            self.positions.push(read_f32_le(rec, p + 4));
            self.positions.push(read_f32_le(rec, p + 8));
        }
        self.indices.push(base);
        self.indices.push(base + 1);
        self.indices.push(base + 2);
        self.kept_triangles += 1;
    }

    /// Feeds the next raw slice of post-84-byte Binary STL triangle records.
    pub fn push_chunk(&mut self, chunk: &[u8]) {
        if chunk.is_empty() {
            return;
        }
        let mut cursor = 0;
        if !self.tail.is_empty() {
            let need = TRIANGLE_RECORD_BYTES - self.tail.len();
            if chunk.len() < need {
                self.tail.extend_from_slice(chunk);
                return;
            }
            let mut record = [0_u8; TRIANGLE_RECORD_BYTES];
            let tail_len = self.tail.len();
            record[..tail_len].copy_from_slice(&self.tail);
            record[tail_len..].copy_from_slice(&chunk[..need]);
            self.tail.clear();
            cursor = need;
            self.push_record(&record);
        }
        while cursor + TRIANGLE_RECORD_BYTES <= chunk.len() {
            self.push_record(&chunk[cursor..cursor + TRIANGLE_RECORD_BYTES]);
            cursor += TRIANGLE_RECORD_BYTES;
        }
        if cursor < chunk.len() {
            self.tail.extend_from_slice(&chunk[cursor..]);
        }
    }

    /// Finalizes the accumulated mesh and returns `(mesh, stride)`.
    pub fn finish(self) -> Result<(Mesh3dData, u32), Model3dError> {
        if self.kept_triangles == 0 {
            return Err(Model3dError::open_failed(
                "Streaming Binary STL contains no renderable triangles.",
            ));
        }
        let (center, radius) = compute_bounds(&self.positions);
        let stride_u32 = u32::try_from(self.stride).unwrap_or(u32::MAX);
        Ok((
            Mesh3dData {
                positions: self.positions,
                indices: self.indices,
                face_colors: None,
                center,
                radius,
            },
            stride_u32,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::StlStreamDecimator;

    fn make_triangle(x: f32) -> [u8; 50] {
        let mut rec = [0_u8; 50];
        rec[12..16].copy_from_slice(&x.to_le_bytes());
        rec[24..28].copy_from_slice(&(x + 1.0).to_le_bytes());
        rec[40..44].copy_from_slice(&1.0_f32.to_le_bytes());
        rec
    }

    #[test]
    fn decimates_across_arbitrary_chunk_boundaries() {
        let mut raw = Vec::new();
        for i in 0_u16..10 {
            raw.extend_from_slice(&make_triangle(f32::from(i)));
        }
        let mut dec = StlStreamDecimator::new(10, 4);
        assert_eq!(dec.stride(), 3);
        // Feed odd-sized chunks that split every 50-byte triangle record.
        for chunk in raw.chunks(17) {
            dec.push_chunk(chunk);
        }
        let (mesh, stride) = dec.finish().expect("finish must succeed");
        assert_eq!(stride, 3);
        assert_eq!(mesh.face_count(), 4);
        assert_eq!(mesh.vertex_count(), 12);
    }
}
