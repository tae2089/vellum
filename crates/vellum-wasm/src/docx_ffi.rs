//! C ABI FFI entrypoints for full Rust DOCX archive parsing (#3890).

use std::ffi::{CStr, CString};
use std::os::raw::c_char;

use vellum_core::docx::types::DocxParseOptions;
use vellum_core::docx::{parse_docx_archive_binary, parse_docx_archive_json};

fn into_c_string(s: String) -> *mut c_char {
    CString::new(s)
        .unwrap_or_else(|_| CString::new(r#"{"ok":false,"code":"DOCUMENT_OPEN_FAILED","message":"NUL byte in DOCX JSON output"}"#).expect("static json"))
        .into_raw()
}

unsafe fn parse_options(options_json_ptr: *const c_char) -> DocxParseOptions {
    if options_json_ptr.is_null() {
        return DocxParseOptions::default();
    }
    unsafe { CStr::from_ptr(options_json_ptr) }
        .to_str()
        .ok()
        .filter(|s| !s.is_empty())
        .and_then(|s| serde_json::from_str::<DocxParseOptions>(s).ok())
        .unwrap_or_default()
}

/// Parses raw DOCX ZIP bytes into a JSON envelope (`{ ok, document } | { ok: false, code, message }`).
///
/// # Safety
/// Caller must provide valid pointers for `bytes_ptr` (length `bytes_len`), `file_name_ptr`, and optional `options_json_ptr`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_parse_docx_archive(
    bytes_ptr: *const u8,
    bytes_len: usize,
    file_name_ptr: *const c_char,
    options_json_ptr: *const c_char,
) -> *mut c_char {
    let bytes = if bytes_ptr.is_null() || bytes_len == 0 {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(bytes_ptr, bytes_len) }
    };
    let file_name = if file_name_ptr.is_null() {
        "document.docx"
    } else {
        unsafe { CStr::from_ptr(file_name_ptr) }
            .to_str()
            .unwrap_or("document.docx")
    };
    let opts = unsafe { parse_options(options_json_ptr) };
    into_c_string(parse_docx_archive_json(bytes, file_name, &opts))
}

/// Parses raw DOCX ZIP bytes into a `VDW1` binary frame; writes byte length to `out_len_ptr`.
///
/// # Safety
/// Caller must provide valid pointers for `bytes_ptr`, `file_name_ptr`, optional `options_json_ptr`, and writable `out_len_ptr`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_parse_docx_archive_bin(
    bytes_ptr: *const u8,
    bytes_len: usize,
    file_name_ptr: *const c_char,
    options_json_ptr: *const c_char,
    out_len_ptr: *mut usize,
) -> *mut u8 {
    if out_len_ptr.is_null() {
        return std::ptr::null_mut();
    }
    let bytes = if bytes_ptr.is_null() || bytes_len == 0 {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(bytes_ptr, bytes_len) }
    };
    let file_name = if file_name_ptr.is_null() {
        "document.docx"
    } else {
        unsafe { CStr::from_ptr(file_name_ptr) }
            .to_str()
            .unwrap_or("document.docx")
    };
    let opts = unsafe { parse_options(options_json_ptr) };
    let mut frame = parse_docx_archive_binary(bytes, file_name, &opts);
    frame.shrink_to_fit();
    let len = frame.len();
    let ptr = frame.as_mut_ptr();
    std::mem::forget(frame);
    unsafe {
        *out_len_ptr = len;
    }
    ptr
}
