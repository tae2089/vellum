//! C ABI FFI exports for Phase 44 core compute (bounded DEFLATE/zlib inflate and PDF GC).

use std::os::raw::c_char;

use vellum_core::analyze_pdf_gc;
use vellum_core::zlib_inflate::{inflate_raw, zlib_inflate};

use crate::binary_ffi::alloc_out_bytes;
use crate::into_c_string;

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

/// Analyzes PDF indirect object reachability and duplicate streams in Rust WASM,
/// returning a JSON-serialized `PdfGcReport` C string (free with `vellum_rs_free_string`).
///
/// # Safety
/// `pdf_ptr` must be valid for `pdf_len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_analyze_pdf_gc_json(
    pdf_ptr: *const u8,
    pdf_len: usize,
) -> *mut c_char {
    if pdf_ptr.is_null() || pdf_len == 0 {
        return std::ptr::null_mut();
    }
    let pdf = unsafe { std::slice::from_raw_parts(pdf_ptr, pdf_len) };
    let report = analyze_pdf_gc(pdf);
    match serde_json::to_string(&report) {
        Ok(json) => into_c_string(json),
        Err(_) => std::ptr::null_mut(),
    }
}
