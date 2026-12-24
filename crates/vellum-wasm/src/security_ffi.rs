use std::ffi::CStr;
use std::os::raw::c_char;

use vellum_core::{
    analyze_pdf_gc, redact_content_stream_text, validate_pdf_compliance, verify_pdf_signatures,
    verify_pdf_signatures_with_options,
};

use crate::into_c_string;

/// Inspects raw PDF bytes for `/ByteRange` + `/Contents` digital signatures and returns JSON.
///
/// # Safety
/// If non-null, `bytes_ptr` must point to at least `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_verify_pdf_signatures(
    bytes_ptr: *const u8,
    len: usize,
) -> *mut c_char {
    if bytes_ptr.is_null() || len == 0 {
        return std::ptr::null_mut();
    }
    let slice = unsafe { std::slice::from_raw_parts(bytes_ptr, len) };
    let report = verify_pdf_signatures(slice);
    match serde_json::to_string(&report) {
        Ok(json) => into_c_string(json),
        Err(_) => std::ptr::null_mut(),
    }
}

/// Inspects raw PDF bytes with optional trusted root CA SHA-256 fingerprints (comma-separated)
/// and UTC timestamp (`YYMMDDHHMMSSZ` / `YYYYMMDDHHMMSSZ`) for expiry validation.
///
/// # Safety
/// If non-null, `bytes_ptr` must point to at least `len` readable bytes, and optional string
/// pointers must be valid NUL-terminated UTF-8 C strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_verify_pdf_signatures_with_options(
    bytes_ptr: *const u8,
    len: usize,
    trusted_fps_csv_ptr: *const c_char,
    now_utc_ptr: *const c_char,
) -> *mut c_char {
    if bytes_ptr.is_null() || len == 0 {
        return std::ptr::null_mut();
    }
    let slice = unsafe { std::slice::from_raw_parts(bytes_ptr, len) };
    let trusted_raw = if trusted_fps_csv_ptr.is_null() {
        ""
    } else {
        (unsafe { CStr::from_ptr(trusted_fps_csv_ptr) })
            .to_str()
            .unwrap_or("")
    };
    let fps: Vec<&str> = trusted_raw
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    let now_utc = if now_utc_ptr.is_null() {
        None
    } else {
        (unsafe { CStr::from_ptr(now_utc_ptr) })
            .to_str()
            .ok()
            .filter(|s| !s.trim().is_empty())
    };
    let report = verify_pdf_signatures_with_options(slice, &fps, now_utc);
    match serde_json::to_string(&report) {
        Ok(json) => into_c_string(json),
        Err(_) => std::ptr::null_mut(),
    }
}

/// Inspects raw PDF bytes for PDF/A and PDF/UA compliance and returns a JSON report.
///
/// # Safety
/// If non-null, `bytes_ptr` must point to at least `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_validate_pdf_compliance(
    bytes_ptr: *const u8,
    len: usize,
) -> *mut c_char {
    if bytes_ptr.is_null() || len == 0 {
        return std::ptr::null_mut();
    }
    let slice = unsafe { std::slice::from_raw_parts(bytes_ptr, len) };
    let report = validate_pdf_compliance(slice);
    match serde_json::to_string(&report) {
        Ok(json) => into_c_string(json),
        Err(_) => std::ptr::null_mut(),
    }
}

/// Analyzes indirect PDF objects for reachability GC and SHA-256 duplicate streams.
///
/// # Safety
/// If non-null, `bytes_ptr` must point to at least `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_analyze_pdf_gc(bytes_ptr: *const u8, len: usize) -> *mut c_char {
    if bytes_ptr.is_null() || len == 0 {
        return std::ptr::null_mut();
    }
    let slice = unsafe { std::slice::from_raw_parts(bytes_ptr, len) };
    let report = analyze_pdf_gc(slice);
    match serde_json::to_string(&report) {
        Ok(json) => into_c_string(json),
        Err(_) => std::ptr::null_mut(),
    }
}

/// Redacts matching target substrings inside PDF `BT ... ET` literal strings and returns JSON.
///
/// # Safety
/// If non-null, `stream_ptr` and `target_ptr` must be valid NUL-terminated UTF-8 C strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_redact_content_stream(
    stream_ptr: *const c_char,
    target_ptr: *const c_char,
) -> *mut c_char {
    if stream_ptr.is_null() || target_ptr.is_null() {
        return std::ptr::null_mut();
    }
    let Ok(stream) = (unsafe { CStr::from_ptr(stream_ptr) }).to_str() else {
        return std::ptr::null_mut();
    };
    let Ok(target) = (unsafe { CStr::from_ptr(target_ptr) }).to_str() else {
        return std::ptr::null_mut();
    };
    let (rewritten, replacements) = redact_content_stream_text(stream, target);
    let response = serde_json::json!({
        "stream": rewritten,
        "replacements": replacements,
    });
    into_c_string(response.to_string())
}

#[cfg(test)]
mod tests {
    use std::ffi::CString;

    use super::*;
    use crate::vellum_rs_free_string;

    #[test]
    fn security_ffi_verifies_and_redacts() {
        let pdf = b"%PDF-1.7\n%%EOF";
        let stream = CString::new("BT (Token 1234 Keep) Tj ET").expect("stream");
        let target = CString::new("1234 ").expect("target");

        unsafe {
            let sig_ptr = vellum_rs_verify_pdf_signatures(pdf.as_ptr(), pdf.len());
            assert!(!sig_ptr.is_null());
            let sig_json = CStr::from_ptr(sig_ptr).to_str().expect("json");
            assert!(sig_json.contains("\"hasSignatures\":false"));
            vellum_rs_free_string(sig_ptr);

            let red_ptr = vellum_rs_redact_content_stream(stream.as_ptr(), target.as_ptr());
            assert!(!red_ptr.is_null());
            let red_json = CStr::from_ptr(red_ptr).to_str().expect("json");
            assert!(red_json.contains("\"replacements\":1"));
            assert!(red_json.contains("(Token Keep)"));
            vellum_rs_free_string(red_ptr);

            let comp_ptr = vellum_rs_validate_pdf_compliance(pdf.as_ptr(), pdf.len());
            assert!(!comp_ptr.is_null());
            let comp_json = CStr::from_ptr(comp_ptr).to_str().expect("compliance json");
            assert!(comp_json.contains("\"isPdfaCompliant\":false"));
            assert!(comp_json.contains("\"isPdfuaCompliant\":false"));
            vellum_rs_free_string(comp_ptr);
        }
    }
}
