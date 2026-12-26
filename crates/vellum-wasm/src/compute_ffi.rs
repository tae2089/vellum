//! C ABI FFI exports for Phase 44 core compute (bounded DEFLATE/zlib inflate and PDF GC).

use std::os::raw::c_char;

use vellum_core::analyze_pdf_gc;
use vellum_core::compute_hash_2b;
use vellum_core::dicom_rle::decode_dicom_rle_frame;
use vellum_core::image_ops::{bilinear_downsample, unfilter_png_rows};
use vellum_core::tiff_ccitt::decode_tiff_ccitt;
use vellum_core::tiff_lzw::decode_tiff_lzw;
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

/// Bilinearly resamples interleaved 8-bit image pixels in Rust WASM.
///
/// # Safety
/// `src_ptr` must be valid for `src_len` bytes; `out_len` must be writable.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn vellum_rs_bilinear_downsample(
    src_ptr: *const u8,
    src_len: usize,
    src_w: usize,
    src_h: usize,
    dst_w: usize,
    dst_h: usize,
    channels: usize,
    out_len: *mut usize,
) -> *mut u8 {
    if src_ptr.is_null() || out_len.is_null() || src_len == 0 {
        return std::ptr::null_mut();
    }
    let src = unsafe { std::slice::from_raw_parts(src_ptr, src_len) };
    match bilinear_downsample(src, src_w, src_h, dst_w, dst_h, channels) {
        Ok(out) => alloc_out_bytes(out, out_len),
        Err(_) => std::ptr::null_mut(),
    }
}

/// Reverses PNG row prediction filters (0..=4) for interleaved 8-bpc images in Rust WASM.
///
/// # Safety
/// `raw_ptr` must be valid for `raw_len` bytes; `out_len` must be writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_unfilter_png_rows(
    raw_ptr: *const u8,
    raw_len: usize,
    width: usize,
    height: usize,
    channels: usize,
    out_len: *mut usize,
) -> *mut u8 {
    if raw_ptr.is_null() || out_len.is_null() || raw_len == 0 {
        return std::ptr::null_mut();
    }
    let raw = unsafe { std::slice::from_raw_parts(raw_ptr, raw_len) };
    match unfilter_png_rows(raw, width, height, channels) {
        Ok(out) => alloc_out_bytes(out, out_len),
        Err(_) => std::ptr::null_mut(),
    }
}

/// Decodes an encapsulated DICOM RLE Lossless (`1.2.840.10008.1.2.5`) frame in Rust WASM.
///
/// # Safety
/// `rle_ptr` must be valid for `rle_len` bytes; `out_len` must be writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_decode_dicom_rle_frame(
    rle_ptr: *const u8,
    rle_len: usize,
    width: usize,
    height: usize,
    bits_allocated: usize,
    samples_per_pixel: usize,
    out_len: *mut usize,
) -> *mut u8 {
    if rle_ptr.is_null() || out_len.is_null() || rle_len < 64 {
        return std::ptr::null_mut();
    }
    let rle = unsafe { std::slice::from_raw_parts(rle_ptr, rle_len) };
    match decode_dicom_rle_frame(rle, width, height, bits_allocated, samples_per_pixel) {
        Ok(out) => alloc_out_bytes(out, out_len),
        Err(_) => std::ptr::null_mut(),
    }
}

/// Computes ISO 32000-2 Algorithm 2.B (PDF 2.0 AES-256) 32-byte key hash in Rust WASM.
/// Allows null `pwd_ptr` when `pwd_len == 0` and null `u_ptr` when `u_len == 0`.
///
/// # Safety
/// Non-null pointers must be valid for their declared byte lengths; `out_len` must be writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_compute_hash_2b(
    pwd_ptr: *const u8,
    pwd_len: usize,
    salt_ptr: *const u8,
    salt_len: usize,
    u_ptr: *const u8,
    u_len: usize,
    out_len: *mut usize,
) -> *mut u8 {
    if salt_ptr.is_null() || salt_len < 8 || out_len.is_null() {
        return std::ptr::null_mut();
    }
    let pwd = if pwd_len == 0 || pwd_ptr.is_null() {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(pwd_ptr, pwd_len) }
    };
    let salt = unsafe { std::slice::from_raw_parts(salt_ptr, salt_len) };
    let u_entry = if u_len == 0 || u_ptr.is_null() {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(u_ptr, u_len) }
    };
    match compute_hash_2b(pwd, salt, u_entry) {
        Ok(hash) => alloc_out_bytes(hash.to_vec(), out_len),
        Err(_) => std::ptr::null_mut(),
    }
}

/// Decodes a TIFF 6.0 MSB-first LZW byte stream in Rust WASM.
///
/// # Safety
/// `src_ptr` must be valid for `src_len` bytes; `out_len` must be writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_decode_tiff_lzw(
    src_ptr: *const u8,
    src_len: usize,
    max_len: usize,
    out_len: *mut usize,
) -> *mut u8 {
    if src_ptr.is_null() || out_len.is_null() || src_len == 0 || max_len == 0 {
        return std::ptr::null_mut();
    }
    let src = unsafe { std::slice::from_raw_parts(src_ptr, src_len) };
    match decode_tiff_lzw(src, max_len) {
        Ok(out) => alloc_out_bytes(out, out_len),
        Err(_) => std::ptr::null_mut(),
    }
}

/// Decodes a CCITT Group 3/4 bilevel fax stream in Rust WASM.
/// `flags`: bit 0 = `group4`, bit 1 = `has_eol`, bit 2 = `is_2d`.
///
/// # Safety
/// `src_ptr` must be valid for `src_len` bytes; `out_len` must be writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_decode_tiff_ccitt(
    src_ptr: *const u8,
    src_len: usize,
    width: usize,
    height: usize,
    flags: u32,
    fill_order: u8,
    out_len: *mut usize,
) -> *mut u8 {
    if src_ptr.is_null() || out_len.is_null() || src_len == 0 {
        return std::ptr::null_mut();
    }
    let src = unsafe { std::slice::from_raw_parts(src_ptr, src_len) };
    match decode_tiff_ccitt(src, width, height, flags, fill_order) {
        Ok(out) => alloc_out_bytes(out, out_len),
        Err(_) => std::ptr::null_mut(),
    }
}
