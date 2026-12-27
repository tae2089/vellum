//! C ABI FFI exports for Phase 39 binary crypto, diff, TIFF, DICOM LUT16, and DXF decoders.

use std::ffi::CStr;
use std::os::raw::c_char;

use vellum_core::{
    apply_dicom_lut16_rgba, decode_tiff_page, diff_rgba_buffers, diff_text_lines_linear,
    encrypt_aes_cbc, encrypt_rc4, parse_dxf_stream,
};

use crate::into_c_string;

#[inline(never)]
fn zeroize_volatile(buf: &mut [u8]) {
    for byte in buf.iter_mut() {
        // SAFETY: `byte` is a valid, aligned, uniquely borrowed mutable reference.
        unsafe { std::ptr::write_volatile(byte, 0) };
    }
    std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
}

pub(crate) fn alloc_out_bytes(bytes: Vec<u8>, out_len: *mut usize) -> *mut u8 {
    let mut boxed = bytes.into_boxed_slice();
    unsafe {
        if !out_len.is_null() {
            *out_len = boxed.len();
        }
    }
    let ptr = boxed.as_mut_ptr();
    std::mem::forget(boxed);
    ptr
}

/// Frees a byte buffer previously returned by a `vellum_rs_*` binary FFI function.
///
/// # Safety
/// `ptr` and `len` must match a buffer previously allocated by this module and not freed twice.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_free_bytes(ptr: *mut u8, len: usize) {
    if !ptr.is_null() && len > 0 {
        unsafe {
            let slice = std::slice::from_raw_parts_mut(ptr, len);
            zeroize_volatile(slice);
            let _ = Box::from_raw(slice);
        }
    }
}

/// Encrypts/decrypts `data` with RC4 using `key`, writing output length to `out_len`.
///
/// # Safety
/// Pointers must be valid for their declared byte lengths; `out_len` must be writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_encrypt_rc4(
    key_ptr: *const u8,
    key_len: usize,
    data_ptr: *const u8,
    data_len: usize,
    out_len: *mut usize,
) -> *mut u8 {
    if key_ptr.is_null() || data_ptr.is_null() || out_len.is_null() {
        return std::ptr::null_mut();
    }
    let key = unsafe { std::slice::from_raw_parts(key_ptr, key_len) };
    let data = unsafe { std::slice::from_raw_parts(data_ptr, data_len) };
    match encrypt_rc4(key, data) {
        Ok(out) => alloc_out_bytes(out, out_len),
        Err(_) => std::ptr::null_mut(),
    }
}

/// Encrypts `data` with AES-128/256-CBC (IV prepended) and PKCS#7 padding.
///
/// # Safety
/// Pointers must be valid for their declared lengths (`iv_ptr` must be 16 bytes).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_encrypt_aes_cbc(
    key_ptr: *const u8,
    key_len: usize,
    iv_ptr: *const u8,
    data_ptr: *const u8,
    data_len: usize,
    out_len: *mut usize,
) -> *mut u8 {
    if key_ptr.is_null() || iv_ptr.is_null() || data_ptr.is_null() || out_len.is_null() {
        return std::ptr::null_mut();
    }
    let key = unsafe { std::slice::from_raw_parts(key_ptr, key_len) };
    let iv_slice = unsafe { std::slice::from_raw_parts(iv_ptr, 16) };
    let mut iv = [0u8; 16];
    iv.copy_from_slice(iv_slice);
    let data = unsafe { std::slice::from_raw_parts(data_ptr, data_len) };
    let res = encrypt_aes_cbc(key, &iv, data);
    zeroize_volatile(&mut iv);
    match res {
        Ok(out) => alloc_out_bytes(out, out_len),
        Err(_) => std::ptr::null_mut(),
    }
}

/// Computes RGBA visual diff summary JSON and writes heatmap length to `heatmap_len`.
///
/// # Safety
/// `before_ptr` and `after_ptr` must point to `width * height * 4` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_diff_rgba_json(
    before_ptr: *const u8,
    after_ptr: *const u8,
    len: usize,
    width: u32,
    height: u32,
    threshold: u8,
) -> *mut c_char {
    if before_ptr.is_null() || after_ptr.is_null() {
        return std::ptr::null_mut();
    }
    let before = unsafe { std::slice::from_raw_parts(before_ptr, len) };
    let after = unsafe { std::slice::from_raw_parts(after_ptr, len) };
    match diff_rgba_buffers(before, after, width, height, threshold)
        .ok()
        .and_then(|d| serde_json::to_string(&d.summary).ok())
    {
        Some(json) => into_c_string(json),
        None => std::ptr::null_mut(),
    }
}

/// Computes RGBA visual diff and returns the raw RGBA heatmap buffer directly.
/// Writes changed pixel count (`u32`) to `out_changed` and byte length to `out_len`.
///
/// # Safety
/// `before_ptr` and `after_ptr` must point to `width * height * 4` bytes; out pointers writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_diff_rgba_heatmap(
    before_ptr: *const u8,
    after_ptr: *const u8,
    len: usize,
    width: u32,
    height: u32,
    threshold: u8,
    out_changed: *mut u32,
    out_len: *mut usize,
) -> *mut u8 {
    if before_ptr.is_null() || after_ptr.is_null() || out_changed.is_null() || out_len.is_null() {
        return std::ptr::null_mut();
    }
    let before = unsafe { std::slice::from_raw_parts(before_ptr, len) };
    let after = unsafe { std::slice::from_raw_parts(after_ptr, len) };
    match diff_rgba_buffers(before, after, width, height, threshold) {
        Ok(d) => {
            unsafe {
                *out_changed = u32::try_from(d.summary.changed_pixels).unwrap_or(u32::MAX);
            }
            alloc_out_bytes(d.heatmap, out_len)
        }
        Err(_) => std::ptr::null_mut(),
    }
}

/// Runs linear-space Hirschberg LCS text diff and returns JSON `TextDiffReport`.
///
/// # Safety
/// `before_ptr` and `after_ptr` must be valid NUL-terminated UTF-8 C strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_diff_text_lines_json(
    before_ptr: *const c_char,
    after_ptr: *const c_char,
) -> *mut c_char {
    if before_ptr.is_null() || after_ptr.is_null() {
        return std::ptr::null_mut();
    }
    let Ok(before) = (unsafe { CStr::from_ptr(before_ptr) }).to_str() else {
        return std::ptr::null_mut();
    };
    let Ok(after) = (unsafe { CStr::from_ptr(after_ptr) }).to_str() else {
        return std::ptr::null_mut();
    };
    match diff_text_lines_linear(before, after)
        .ok()
        .and_then(|r| serde_json::to_string(&r).ok())
    {
        Some(json) => into_c_string(json),
        None => std::ptr::null_mut(),
    }
}

/// Decodes a single TIFF page lazily and returns raw RGBA bytes directly (no JSON array bloat).
/// Writes `[width, height, page_count]` as 3 little-endian `u32` values to `out_meta`.
///
/// # Safety
/// `tiff_ptr` valid for `tiff_len`; `out_meta` writable for 3 `u32`s; `out_len` writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_decode_tiff_page_rgba(
    tiff_ptr: *const u8,
    tiff_len: usize,
    page_index: u32,
    out_meta: *mut u32,
    out_len: *mut usize,
) -> *mut u8 {
    if tiff_ptr.is_null() || out_meta.is_null() || out_len.is_null() {
        return std::ptr::null_mut();
    }
    let bytes = unsafe { std::slice::from_raw_parts(tiff_ptr, tiff_len) };
    match decode_tiff_page(bytes, page_index as usize) {
        Ok(p) => {
            let page_count = u32::try_from(p.page_count).unwrap_or(u32::MAX);
            unsafe {
                *out_meta = p.width;
                *out_meta.add(1) = p.height;
                *out_meta.add(2) = page_count;
            }
            alloc_out_bytes(p.rgba, out_len)
        }
        Err(_) => std::ptr::null_mut(),
    }
}

/// Decodes a single TIFF page lazily and returns JSON metadata + RGBA byte array.
///
/// # Safety
/// `tiff_ptr` must be valid for `tiff_len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_decode_tiff_page_json(
    tiff_ptr: *const u8,
    tiff_len: usize,
    page_index: u32,
) -> *mut c_char {
    if tiff_ptr.is_null() {
        return std::ptr::null_mut();
    }
    let bytes = unsafe { std::slice::from_raw_parts(tiff_ptr, tiff_len) };
    match decode_tiff_page(bytes, page_index as usize)
        .ok()
        .and_then(|p| serde_json::to_string(&p).ok())
    {
        Some(json) => into_c_string(json),
        None => std::ptr::null_mut(),
    }
}

/// Applies a 16-bit 65,536-entry DICOM Window/Level LUT, returning an RGBA buffer.
///
/// # Safety
/// `pixels_ptr` must point to `pixel_count` little-endian `u16` values; `out_len` writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_apply_dicom_lut16_rgba(
    pixels_ptr: *const u16,
    width: u32,
    height: u32,
    window_center: f64,
    window_width: f64,
    rescale_slope: f64,
    rescale_intercept: f64,
    monochrome1: i32,
    out_len: *mut usize,
) -> *mut u8 {
    if pixels_ptr.is_null() || out_len.is_null() {
        return std::ptr::null_mut();
    }
    let Some(count) = (width as usize).checked_mul(height as usize) else {
        return std::ptr::null_mut();
    };
    let pixels = unsafe { std::slice::from_raw_parts(pixels_ptr, count) };
    match apply_dicom_lut16_rgba(
        pixels,
        width,
        height,
        window_center,
        window_width,
        rescale_slope,
        rescale_intercept,
        monochrome1 != 0,
    ) {
        Ok(rgba) => alloc_out_bytes(rgba, out_len),
        Err(_) => std::ptr::null_mut(),
    }
}

/// Parses DXF ASCII text in a single pass and returns JSON `DxfStreamDocument`.
///
/// # Safety
/// `dxf_ptr` must be a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_parse_dxf_stream_json(dxf_ptr: *const c_char) -> *mut c_char {
    if dxf_ptr.is_null() {
        return std::ptr::null_mut();
    }
    let Ok(dxf) = (unsafe { CStr::from_ptr(dxf_ptr) }).to_str() else {
        return std::ptr::null_mut();
    };
    match parse_dxf_stream(dxf)
        .ok()
        .and_then(|doc| serde_json::to_string(&doc).ok())
    {
        Some(json) => into_c_string(json),
        None => std::ptr::null_mut(),
    }
}
