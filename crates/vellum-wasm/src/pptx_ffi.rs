//! C ABI FFI entry points for full-archive Rust PPTX parsing (#3883).

use std::ffi::CStr;
use std::os::raw::c_char;

use vellum_core::pptx::types::PptxParseOptions;
use vellum_core::pptx::{parse_pptx_archive_binary, parse_pptx_archive_json};

use crate::binary_ffi::alloc_out_bytes;
use crate::into_c_string;

/// Parses raw `.pptx` archive bytes into a JSON envelope `{ ok: true, presentation }` or
/// `{ ok: false, code, message }`. Free with `vellum_rs_free_string`.
///
/// # Safety
/// - When `bytes_len > 0`, `bytes_ptr` must be valid for reads of `bytes_len` bytes.
/// - When non-null, `file_name_ptr` and `options_json_ptr` must be valid NUL-terminated UTF-8 C strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_parse_pptx_archive(
    bytes_ptr: *const u8,
    bytes_len: usize,
    file_name_ptr: *const c_char,
    options_json_ptr: *const c_char,
) -> *mut c_char {
    let bytes: &[u8] = if bytes_len == 0 {
        &[]
    } else if bytes_ptr.is_null() {
        return into_c_string(
            r#"{"ok":false,"code":"DOCUMENT_OPEN_FAILED","message":"Null PPTX byte buffer."}"#
                .to_string(),
        );
    } else {
        unsafe { std::slice::from_raw_parts(bytes_ptr, bytes_len) }
    };
    let file_name = if file_name_ptr.is_null() {
        "presentation.pptx"
    } else {
        unsafe { CStr::from_ptr(file_name_ptr) }
            .to_str()
            .unwrap_or("presentation.pptx")
    };
    let options: PptxParseOptions = if options_json_ptr.is_null() {
        PptxParseOptions::default()
    } else {
        match unsafe { CStr::from_ptr(options_json_ptr) }.to_str() {
            Ok(s) if !s.trim().is_empty() => serde_json::from_str(s).unwrap_or_default(),
            _ => PptxParseOptions::default(),
        }
    };
    into_c_string(parse_pptx_archive_json(bytes, file_name, &options))
}

/// Parses raw `.pptx` archive bytes into a compact `VPW1` binary buffer.
/// Free with `vellum_rs_free_bytes(ptr, *out_len)`.
///
/// # Safety
/// - When `bytes_len > 0`, `bytes_ptr` must be valid for reads of `bytes_len` bytes.
/// - When non-null, `file_name_ptr` and `options_json_ptr` must be valid NUL-terminated UTF-8 C strings.
/// - `out_len` must be null or a valid writable pointer to `usize`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_parse_pptx_archive_bin(
    bytes_ptr: *const u8,
    bytes_len: usize,
    file_name_ptr: *const c_char,
    options_json_ptr: *const c_char,
    out_len: *mut usize,
) -> *mut u8 {
    let bytes: &[u8] = if bytes_len == 0 {
        &[]
    } else if bytes_ptr.is_null() {
        return alloc_out_bytes(
            parse_pptx_archive_binary(&[], "presentation.pptx", &PptxParseOptions::default()),
            out_len,
        );
    } else {
        unsafe { std::slice::from_raw_parts(bytes_ptr, bytes_len) }
    };
    let file_name = if file_name_ptr.is_null() {
        "presentation.pptx"
    } else {
        unsafe { CStr::from_ptr(file_name_ptr) }
            .to_str()
            .unwrap_or("presentation.pptx")
    };
    let options: PptxParseOptions = if options_json_ptr.is_null() {
        PptxParseOptions::default()
    } else {
        match unsafe { CStr::from_ptr(options_json_ptr) }.to_str() {
            Ok(s) if !s.trim().is_empty() => serde_json::from_str(s).unwrap_or_default(),
            _ => PptxParseOptions::default(),
        }
    };
    alloc_out_bytes(
        parse_pptx_archive_binary(bytes, file_name, &options),
        out_len,
    )
}
