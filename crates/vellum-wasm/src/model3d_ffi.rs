//! C ABI FFI bridge for the Rust 3D mesh store, plane clipping, and Z-buffer rasterizer (#3935).

use std::cell::RefCell;
use std::slice;

use vellum_core::model3d::{
    ClipAxis, ClipPlane3d, FallbackReason, KeepSide, Mesh3dData, Model3dStore, RenderBudget,
};

thread_local! {
    static MODEL3D_STORE: RefCell<Model3dStore> = RefCell::new(Model3dStore::new());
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
