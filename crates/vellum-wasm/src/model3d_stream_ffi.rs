//! C ABI FFI bridge for chunked Binary STL streaming decimation (#3974, #3993).

use std::cell::RefCell;
use std::collections::HashMap;
use std::slice;

use vellum_core::model3d::{Model3dError, StlStreamDecimator};

use crate::model3d_ffi::{encode_v3m1_err, encode_v3m1_ok, finish_frame, insert_store_mesh};

thread_local! {
    static STL_SESSIONS: RefCell<(u32, HashMap<u32, StlStreamDecimator>)> =
        RefCell::new((1, HashMap::new()));
}

/// Begins a chunked Binary STL streaming session, returning a positive session handle.
#[unsafe(no_mangle)]
pub extern "C" fn vellum_rs_model3d_stl_begin(declared_triangles: u32, max_triangles: u32) -> u32 {
    STL_SESSIONS.with(|state| {
        let mut guard = state.borrow_mut();
        let id = guard.0;
        guard.0 = guard.0.wrapping_add(1).max(1);
        guard.1.insert(
            id,
            StlStreamDecimator::new(declared_triangles, max_triangles),
        );
        id
    })
}

/// Feeds a raw slice of post-84-byte Binary STL triangle records into `session_id`.
///
/// # Safety
/// `chunk_ptr` must be valid for `chunk_len` bytes when `chunk_len > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_model3d_stl_push_chunk(
    session_id: u32,
    chunk_ptr: *const u8,
    chunk_len: usize,
) -> i32 {
    if chunk_len > 0 && chunk_ptr.is_null() {
        return 0;
    }
    let chunk = if chunk_len == 0 {
        &[]
    } else {
        unsafe { slice::from_raw_parts(chunk_ptr, chunk_len) }
    };
    STL_SESSIONS.with(|state| {
        let mut guard = state.borrow_mut();
        let Some(session) = guard.1.get_mut(&session_id) else {
            return 0;
        };
        session.push_chunk(chunk);
        1
    })
}

/// Finalizes `session_id`, inserts the decimated mesh into `MODEL3D_STORE`, and returns a `V3M1`
/// frame buffer (released via `vellum_rs_model3d_free_frame`).
///
/// # Safety
/// - `out_frame_len` must be a valid writable pointer to `usize`.
/// - `out_stride` may be null or a valid writable pointer to `u32`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_model3d_stl_finish(
    session_id: u32,
    out_frame_len: *mut usize,
    out_stride: *mut u32,
) -> *mut u8 {
    if out_frame_len.is_null() {
        return std::ptr::null_mut();
    }
    let session = STL_SESSIONS.with(|state| state.borrow_mut().1.remove(&session_id));
    let Some(decimator) = session else {
        let err = Model3dError::open_failed("Unknown Binary STL streaming session.");
        return finish_frame(encode_v3m1_err(&err), out_frame_len);
    };
    let (mesh, stride) = match decimator.finish() {
        Ok(res) => res,
        Err(err) => return finish_frame(encode_v3m1_err(&err), out_frame_len),
    };
    if !out_stride.is_null() {
        unsafe {
            *out_stride = stride;
        }
    }
    let warnings = if stride > 1 {
        vec![format!(
            "3D STL decimated (1/{stride} triangles) to fit streaming memory budget."
        )]
    } else {
        Vec::new()
    };
    let mut frame = encode_v3m1_ok(0, &mesh, &warnings);
    let Some(handle) = insert_store_mesh(mesh) else {
        let err = Model3dError::open_failed("Failed to store streamed STL mesh in WASM store.");
        return finish_frame(encode_v3m1_err(&err), out_frame_len);
    };
    frame[8..12].copy_from_slice(&handle.to_le_bytes());
    finish_frame(frame, out_frame_len)
}

/// Aborts and frees an in-flight Binary STL streaming session.
#[unsafe(no_mangle)]
pub extern "C" fn vellum_rs_model3d_stl_abort(session_id: u32) -> i32 {
    STL_SESSIONS.with(|state| i32::from(state.borrow_mut().1.remove(&session_id).is_some()))
}
