//! C ABI FFI entry point for full-archive Rust XLSX parsing (#3872).

use std::ffi::CStr;
use std::os::raw::c_char;

use vellum_core::xlsx::binary::parse_xlsx_workbook_binary;
use vellum_core::xlsx::parse_xlsx_workbook_json;
use vellum_core::xlsx::types::XlsxParseOptions;

use crate::binary_ffi::alloc_out_bytes;
use crate::into_c_string;

/// Parses raw `.xlsx` archive bytes into a JSON envelope `{ ok: true, workbook }` or
/// `{ ok: false, code, message }`. Free the returned pointer with `vellum_rs_free_string`.
///
/// # Safety
/// - When `bytes_len > 0`, `bytes_ptr` must be valid for reads of `bytes_len` bytes.
/// - When non-null, `file_name_ptr` and `options_json_ptr` must be valid NUL-terminated UTF-8 C strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_parse_xlsx_workbook(
    bytes_ptr: *const u8,
    bytes_len: usize,
    file_name_ptr: *const c_char,
    options_json_ptr: *const c_char,
) -> *mut c_char {
    let bytes: &[u8] = if bytes_len == 0 {
        &[]
    } else if bytes_ptr.is_null() {
        return into_c_string(
            r#"{"ok":false,"code":"DOCUMENT_OPEN_FAILED","message":"Null XLSX byte buffer."}"#
                .to_string(),
        );
    } else {
        unsafe { std::slice::from_raw_parts(bytes_ptr, bytes_len) }
    };

    let file_name = if file_name_ptr.is_null() {
        "workbook.xlsx"
    } else {
        unsafe { CStr::from_ptr(file_name_ptr) }
            .to_str()
            .unwrap_or("workbook.xlsx")
    };

    let options: XlsxParseOptions = if options_json_ptr.is_null() {
        XlsxParseOptions::default()
    } else {
        match unsafe { CStr::from_ptr(options_json_ptr) }.to_str() {
            Ok(s) if !s.trim().is_empty() => serde_json::from_str(s).unwrap_or_default(),
            _ => XlsxParseOptions::default(),
        }
    };

    into_c_string(parse_xlsx_workbook_json(bytes, file_name, &options))
}

/// Parses raw `.xlsx` archive bytes into a compact `VXW1` binary buffer.
/// Free the returned pointer with `vellum_rs_free_bytes(ptr, *out_len)`.
///
/// # Safety
/// - When `bytes_len > 0`, `bytes_ptr` must be valid for reads of `bytes_len` bytes.
/// - When non-null, `file_name_ptr` and `options_json_ptr` must be valid NUL-terminated UTF-8 C strings.
/// - `out_len` must be null or a valid writable pointer to `usize`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_parse_xlsx_workbook_bin(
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
            parse_xlsx_workbook_binary(&[], "workbook.xlsx", &XlsxParseOptions::default()),
            out_len,
        );
    } else {
        unsafe { std::slice::from_raw_parts(bytes_ptr, bytes_len) }
    };

    let file_name = if file_name_ptr.is_null() {
        "workbook.xlsx"
    } else {
        unsafe { CStr::from_ptr(file_name_ptr) }
            .to_str()
            .unwrap_or("workbook.xlsx")
    };

    let options: XlsxParseOptions = if options_json_ptr.is_null() {
        XlsxParseOptions::default()
    } else {
        match unsafe { CStr::from_ptr(options_json_ptr) }.to_str() {
            Ok(s) if !s.trim().is_empty() => serde_json::from_str(s).unwrap_or_default(),
            _ => XlsxParseOptions::default(),
        }
    };

    alloc_out_bytes(
        parse_xlsx_workbook_binary(bytes, file_name, &options),
        out_len,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vellum_rs_free_string;
    use std::ffi::CString;

    #[test]
    fn ffi_returns_error_envelope_for_invalid_zip() {
        let bad = b"not-a-zip";
        let name = CString::new("bad.xlsx").expect("cstring");
        let ptr = unsafe {
            vellum_rs_parse_xlsx_workbook(bad.as_ptr(), bad.len(), name.as_ptr(), std::ptr::null())
        };
        assert!(!ptr.is_null());
        let json = unsafe { CStr::from_ptr(ptr) }
            .to_str()
            .expect("utf8")
            .to_string();
        unsafe { vellum_rs_free_string(ptr) };
        assert!(json.contains(r#""ok":false"#));
        assert!(json.contains("DOCUMENT_OPEN_FAILED"));
    }
}
