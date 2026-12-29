//! C ABI FFI bridge for the Rust 3D mesh store, plane clipping, and Z-buffer rasterizer (#3935).

use std::cell::RefCell;
use std::slice;

use vellum_core::model3d::{
    ClipAxis, ClipPlane3d, FallbackReason, KeepSide, Mesh3dData, Model3dError, Model3dErrorKind,
    Model3dLimits, Model3dStore, RenderBudget, parse_model3d_bytes,
};

thread_local! {
    static MODEL3D_STORE: RefCell<Model3dStore> = RefCell::new(Model3dStore::new());
}

pub(crate) fn insert_store_mesh(mesh: Mesh3dData) -> Option<u32> {
    MODEL3D_STORE.with(|store| store.borrow_mut().insert(mesh).ok())
}

fn decode_clip_plane(clip_mode: u32, clip_pos: f64) -> Option<ClipPlane3d> {
    if !clip_pos.is_finite() {
        return None;
    }
    let (axis, keep_side) = match clip_mode {
        1 => (ClipAxis::X, KeepSide::Positive),
        2 => (ClipAxis::X, KeepSide::Negative),
        3 => (ClipAxis::Y, KeepSide::Positive),
        4 => (ClipAxis::Y, KeepSide::Negative),
        5 => (ClipAxis::Z, KeepSide::Positive),
        6 => (ClipAxis::Z, KeepSide::Negative),
        _ => return None,
    };
    Some(ClipPlane3d {
        axis,
        position: clip_pos,
        keep_side,
    })
}

/// Uploads a flat indexed 3D mesh into the thread-local WASM `Model3dStore`.
///
/// Returns a positive `u32` handle on success, or `0` on invalid input/limit failure.
///
/// # Safety
/// - `positions_ptr` must be valid for `vert_count * 3` `f32` elements when `vert_count > 0`.
/// - `indices_ptr` must be valid for `face_count * 3` `u32` elements when `face_count > 0`.
/// - If `face_colors_ptr` is non-null, it must be valid for `face_colors_len` bytes (`face_count * 4`,
///   encoded as `[has_color, r, g, b]` per face).
/// - `center_ptr` must be valid for `3` `f64` elements.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_model3d_upload(
    positions_ptr: *const f32,
    vert_count: u32,
    indices_ptr: *const u32,
    face_count: u32,
    face_colors_ptr: *const u8,
    face_colors_len: u32,
    center_ptr: *const f64,
    radius: f64,
) -> u32 {
    if center_ptr.is_null() {
        return 0;
    }
    let Some(pos_len) = (vert_count as usize).checked_mul(3) else {
        return 0;
    };
    let Some(idx_len) = (face_count as usize).checked_mul(3) else {
        return 0;
    };
    if (pos_len > 0 && positions_ptr.is_null()) || (idx_len > 0 && indices_ptr.is_null()) {
        return 0;
    }
    let positions = if pos_len == 0 {
        Vec::new()
    } else {
        unsafe { slice::from_raw_parts(positions_ptr, pos_len) }.to_vec()
    };
    let indices = if idx_len == 0 {
        Vec::new()
    } else {
        unsafe { slice::from_raw_parts(indices_ptr, idx_len) }.to_vec()
    };
    let face_colors = if face_colors_ptr.is_null() || face_colors_len == 0 {
        None
    } else {
        let Some(expected) = (face_count as usize).checked_mul(4) else {
            return 0;
        };
        if face_colors_len as usize != expected {
            return 0;
        }
        let raw = unsafe { slice::from_raw_parts(face_colors_ptr, expected) };
        let parsed = raw
            .as_chunks::<4>()
            .0
            .iter()
            .map(|&[has, r, g, b]| (has != 0).then_some([r, g, b]))
            .collect();
        Some(parsed)
    };
    let center_slice = unsafe { slice::from_raw_parts(center_ptr, 3) };
    let mesh = Mesh3dData {
        positions,
        indices,
        face_colors,
        center: [center_slice[0], center_slice[1], center_slice[2]],
        radius,
    };
    MODEL3D_STORE.with(|store| store.borrow_mut().insert(mesh).unwrap_or(0))
}

/// Frees a 3D mesh handle previously returned by `vellum_rs_model3d_upload`.
/// Returns `1` if the handle existed and was removed, or `0` otherwise.
#[unsafe(no_mangle)]
pub extern "C" fn vellum_rs_model3d_free(handle: u32) -> i32 {
    MODEL3D_STORE.with(|store| i32::from(store.borrow_mut().remove(handle)))
}

/// Rasterizes the mesh at `handle` into its reusable RGBA scratch buffer.
///
/// Returns:
/// - `1` on full render (`*out_rgba_ptr` points to `rw * rh * 4` bytes until next render/free)
/// - `2` when simplified fallback budget was exceeded (`*out_rgba_ptr` is null)
/// - `0` on invalid input or missing handle
///
/// `out_stats_ptr` receives 4 `u32` values: `[faces_processed, pixel_steps_u32, simplified, reason]`,
/// where `reason` is `0` (none), `1` (faces), or `2` (pixel_steps).
///
/// # Safety
/// - `out_rgba_ptr` must be a valid writable pointer to 1 `*const u8`.
/// - `out_stats_ptr` must be a valid writable pointer to 4 `u32` values.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments, clippy::cast_possible_truncation)]
pub unsafe extern "C" fn vellum_rs_model3d_render_rgba(
    handle: u32,
    rw: u32,
    rh: u32,
    yaw: f64,
    pitch: f64,
    zoom: f64,
    clip_mode: u32,
    clip_pos: f64,
    max_faces: u32,
    max_pixel_steps: u32,
    out_rgba_ptr: *mut *const u8,
    out_stats_ptr: *mut u32,
) -> i32 {
    if out_rgba_ptr.is_null() || out_stats_ptr.is_null() {
        return 0;
    }
    let clip = decode_clip_plane(clip_mode, clip_pos);
    let budget = RenderBudget {
        max_faces: max_faces as usize,
        max_pixel_steps: u64::from(max_pixel_steps),
    };
    MODEL3D_STORE.with(|store| {
        let mut guard = store.borrow_mut();
        let Ok((stats, rgba)) = guard.render(handle, rw, rh, yaw, pitch, zoom, clip, budget) else {
            unsafe {
                *out_rgba_ptr = std::ptr::null();
            }
            return 0;
        };
        let reason_code = match stats.fallback_reason {
            None => 0,
            Some(FallbackReason::Faces) => 1,
            Some(FallbackReason::PixelSteps) => 2,
        };
        let out_stats = unsafe { slice::from_raw_parts_mut(out_stats_ptr, 4) };
        out_stats[0] = stats.faces_processed;
        out_stats[1] = stats.pixel_steps.min(u64::from(u32::MAX)) as u32;
        out_stats[2] = u32::from(stats.simplified);
        out_stats[3] = reason_code;
        if let Some(pixels) = rgba {
            unsafe {
                *out_rgba_ptr = pixels.as_ptr();
            }
            1
        } else {
            unsafe {
                *out_rgba_ptr = std::ptr::null();
            }
            2
        }
    })
}

pub(crate) fn encode_v3m1_err(err: &Model3dError) -> Vec<u8> {
    let code_byte = match err.kind {
        Model3dErrorKind::DocumentOpenFailed => 1_u8,
        Model3dErrorKind::GltfResourceMissing => 2_u8,
    };
    let msg = err.message.as_bytes();
    let msg_len = u32::try_from(msg.len()).unwrap_or(0);
    let mut out = Vec::with_capacity(12 + msg.len());
    out.extend_from_slice(b"V3M1");
    out.push(0_u8);
    out.push(code_byte);
    out.extend_from_slice(&[0_u8, 0_u8]);
    out.extend_from_slice(&msg_len.to_le_bytes());
    out.extend_from_slice(&msg[..(msg_len as usize)]);
    out
}

pub(crate) fn encode_v3m1_ok(handle: u32, mesh: &Mesh3dData, warnings: &[String]) -> Vec<u8> {
    let vert_count = u32::try_from(mesh.vertex_count()).unwrap_or(0);
    let face_count = u32::try_from(mesh.face_count()).unwrap_or(0);
    let has_colors = u32::from(mesh.face_colors.is_some());
    let warnings_json = if warnings.is_empty() {
        Vec::new()
    } else {
        serde_json::to_vec(warnings).unwrap_or_default()
    };
    let warn_len = u32::try_from(warnings_json.len()).unwrap_or(0);
    let pos_bytes_len = mesh.positions.len() * 4;
    let idx_bytes_len = mesh.indices.len() * 4;
    let col_bytes_len = if has_colors == 1 {
        mesh.face_count() * 4
    } else {
        0
    };
    let total = 64 + pos_bytes_len + idx_bytes_len + col_bytes_len + (warn_len as usize);
    let mut out = Vec::with_capacity(total);
    out.extend_from_slice(b"V3M1");
    out.push(1_u8);
    out.extend_from_slice(&[0_u8, 0_u8, 0_u8]);
    out.extend_from_slice(&handle.to_le_bytes());
    out.extend_from_slice(&vert_count.to_le_bytes());
    out.extend_from_slice(&face_count.to_le_bytes());
    out.extend_from_slice(&has_colors.to_le_bytes());
    out.extend_from_slice(&warn_len.to_le_bytes());
    out.extend_from_slice(&0_u32.to_le_bytes());
    out.extend_from_slice(&mesh.center[0].to_le_bytes());
    out.extend_from_slice(&mesh.center[1].to_le_bytes());
    out.extend_from_slice(&mesh.center[2].to_le_bytes());
    out.extend_from_slice(&mesh.radius.to_le_bytes());
    for &p in &mesh.positions {
        out.extend_from_slice(&p.to_le_bytes());
    }
    for &idx in &mesh.indices {
        out.extend_from_slice(&idx.to_le_bytes());
    }
    if let Some(colors) = &mesh.face_colors {
        for c in colors {
            match c {
                Some([r, g, b]) => out.extend_from_slice(&[1, *r, *g, *b]),
                None => out.extend_from_slice(&[0, 0, 0, 0]),
            }
        }
    }
    out.extend_from_slice(&warnings_json[..(warn_len as usize)]);
    out
}

pub(crate) fn finish_frame(frame: Vec<u8>, out_frame_len: *mut usize) -> *mut u8 {
    let mut boxed = frame.into_boxed_slice();
    let len = boxed.len();
    let ptr = boxed.as_mut_ptr();
    std::mem::forget(boxed);
    unsafe {
        *out_frame_len = len;
    }
    ptr
}

/// Parses 3D model bytes into a flat `Model3dStore` handle and returns a `V3M1` binary frame.
///
/// # Safety
/// - `bytes_ptr`, `file_name_ptr`, `mime_ptr` must be valid for their given lengths when len > 0.
/// - `out_frame_len` must be a valid writable pointer to `usize`.
/// - Returned pointer must be released with `vellum_rs_model3d_free_frame`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_model3d_parse_handle(
    bytes_ptr: *const u8,
    bytes_len: usize,
    file_name_ptr: *const u8,
    file_name_len: usize,
    mime_ptr: *const u8,
    mime_len: usize,
    out_frame_len: *mut usize,
) -> *mut u8 {
    if out_frame_len.is_null() {
        return std::ptr::null_mut();
    }
    let bytes = if bytes_len == 0 || bytes_ptr.is_null() {
        &[]
    } else {
        unsafe { slice::from_raw_parts(bytes_ptr, bytes_len) }
    };
    let file_name = if file_name_len == 0 || file_name_ptr.is_null() {
        ""
    } else {
        let raw = unsafe { slice::from_raw_parts(file_name_ptr, file_name_len) };
        std::str::from_utf8(raw).unwrap_or("")
    };
    let mime_type = if mime_len == 0 || mime_ptr.is_null() {
        ""
    } else {
        let raw = unsafe { slice::from_raw_parts(mime_ptr, mime_len) };
        std::str::from_utf8(raw).unwrap_or("")
    };
    let parsed = match parse_model3d_bytes(bytes, file_name, mime_type, Model3dLimits::default()) {
        Ok(p) => p,
        Err(err) => return finish_frame(encode_v3m1_err(&err), out_frame_len),
    };
    // Serialize the frame before moving `parsed.mesh` into the store to avoid duplicating buffers.
    let mut frame = encode_v3m1_ok(0, &parsed.mesh, &parsed.warnings);
    let handle = MODEL3D_STORE.with(|store| store.borrow_mut().insert(parsed.mesh));
    let Ok(handle) = handle else {
        let err = Model3dError::open_failed("Failed to store parsed 3D mesh in WASM store.");
        return finish_frame(encode_v3m1_err(&err), out_frame_len);
    };
    frame[8..12].copy_from_slice(&handle.to_le_bytes());
    finish_frame(frame, out_frame_len)
}

/// Frees a `V3M1` binary frame returned by `vellum_rs_model3d_parse_handle`.
///
/// # Safety
/// `ptr` and `len` must match the exact buffer returned by `vellum_rs_model3d_parse_handle`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_model3d_free_frame(ptr: *mut u8, len: usize) {
    if !ptr.is_null() && len > 0 {
        unsafe {
            let _ = Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len));
        }
    }
}
