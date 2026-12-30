//! C ABI FFI wrapper for `vellum_core::jpeg_encode::encode_jpeg` (#3990).

use std::slice;

use vellum_core::jpeg_encode::{JpegDetail, encode_jpeg};

/// Encodes a PDFium bitmap buffer (`bpp` in `{1, 3, 4}`) to baseline JPEG.
/// `detail` is 0 for 4:2:0 or 1 for 4:4:4 with clean black edges (#4008).
/// Returns a heap-allocated buffer whose length is written to `*out_len_ptr` (free via
/// `vellum_rs_free_bytes`), or null on invalid inputs or encoding failure.
///
/// # Safety
/// `pixels_ptr` must be valid for reads of `pixels_len` bytes, and `out_len_ptr` must be a valid
/// writable pointer (or null, in which case null is returned).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_encode_jpeg(
    pixels_ptr: *const u8,
    pixels_len: usize,
    width: u32,
    height: u32,
    stride: u32,
    bpp: u32,
    grayscale: u32,
    quality: u32,
    detail: u32,
    out_len_ptr: *mut usize,
) -> *mut u8 {
    if pixels_ptr.is_null() || out_len_ptr.is_null() {
        return std::ptr::null_mut();
    }
    let Ok(bpp_u8) = u8::try_from(bpp) else {
        return std::ptr::null_mut();
    };
    let detail = match detail {
        0 => JpegDetail::Subsampled,
        1 => JpegDetail::CleanBlackEdges,
        _ => return std::ptr::null_mut(),
    };
    let q_u8 = u8::try_from(quality.clamp(1, 100)).unwrap_or(82);
    let pixels = unsafe { slice::from_raw_parts(pixels_ptr, pixels_len) };
    let Ok(encoded) = encode_jpeg(
        pixels,
        width,
        height,
        stride,
        bpp_u8,
        grayscale != 0,
        q_u8,
        detail,
    ) else {
        return std::ptr::null_mut();
    };
    let len = encoded.len();
    let boxed = encoded.into_boxed_slice();
    let ptr = Box::into_raw(boxed).cast::<u8>();
    unsafe {
        *out_len_ptr = len;
    }
    ptr
}
