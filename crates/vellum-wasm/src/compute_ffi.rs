//! C ABI FFI exports for Phase 44 core compute (bounded DEFLATE/zlib inflate and PDF GC).

use vellum_core::zlib_inflate::{inflate_raw, zlib_inflate};

use crate::binary_ffi::alloc_out_bytes;

/// Decompresses a raw RFC 1951 DEFLATE stream in Rust WASM with a strict `max_bytes` cap.
///
/// # Safety
/// `data_ptr` must be valid for `data_len` bytes; `out_len` must be writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_inflate_raw(
    data_ptr: *const u8,
    data_len: usize,
    max_bytes: usize,
    out_len: *mut usize,
) -> *mut u8 {
    if data_ptr.is_null() || out_len.is_null() || data_len == 0 {
        return std::ptr::null_mut();
    }
    let data = unsafe { std::slice::from_raw_parts(data_ptr, data_len) };
    match inflate_raw(data, max_bytes) {
        Ok(out) => alloc_out_bytes(out, out_len),
        Err(_) => std::ptr::null_mut(),
    }
}

/// Decompresses an RFC 1950 zlib stream in Rust WASM with a strict `max_bytes` cap.
///
/// # Safety
/// `data_ptr` must be valid for `data_len` bytes; `out_len` must be writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_inflate_zlib(
    data_ptr: *const u8,
    data_len: usize,
    max_bytes: usize,
    out_len: *mut usize,
) -> *mut u8 {
    if data_ptr.is_null() || out_len.is_null() || data_len == 0 {
        return std::ptr::null_mut();
    }
    let data = unsafe { std::slice::from_raw_parts(data_ptr, data_len) };
    match zlib_inflate(data, max_bytes) {
        Ok(out) => alloc_out_bytes(out, out_len),
        Err(_) => std::ptr::null_mut(),
    }
}
