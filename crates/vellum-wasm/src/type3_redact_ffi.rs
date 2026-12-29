//! C ABI FFI exports for single-pass multi-page Type 3 PDF content-stream redaction (#3956).

use std::ffi::CStr;
use std::os::raw::c_char;

use vellum_core::pdf_redact_post::{PostRedactRequest, scrub_and_verify_redacted_pdf};
use vellum_core::pdf_type3_redact::{
    Type3BatchRedactRequest, redact_type3_pages_batch, scrub_pages_tree_resources,
};

use crate::binary_ffi::alloc_out_bytes;
use crate::into_c_string;

/// Redacts multiple Type 3 font pages in a single PDF parse, prune, and classic-xref rebuild.
/// Writes metadata JSON to `*out_meta_json_ptr` (free via `vellum_rs_free_string`) and returns
/// output PDF bytes (free via `vellum_rs_free_bytes`) or null when all pages fell back.
///
/// # Safety
/// `pdf_ptr` must be valid for `pdf_len` bytes, `req_json_ptr` must be a valid UTF-8 C string,
/// and `out_meta_json_ptr` / `out_pdf_len` must be valid writable pointers.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_redact_type3_pages_batch(
    pdf_ptr: *const u8,
    pdf_len: usize,
    req_json_ptr: *const c_char,
    out_meta_json_ptr: *mut *mut c_char,
    out_pdf_len: *mut usize,
) -> *mut u8 {
    if !out_pdf_len.is_null() {
        unsafe { *out_pdf_len = 0 };
    }
    if !out_meta_json_ptr.is_null() {
        unsafe { *out_meta_json_ptr = std::ptr::null_mut() };
    }
    if pdf_ptr.is_null()
        || pdf_len == 0
        || req_json_ptr.is_null()
        || out_meta_json_ptr.is_null()
        || out_pdf_len.is_null()
    {
        return std::ptr::null_mut();
    }
    let pdf_bytes = unsafe { std::slice::from_raw_parts(pdf_ptr, pdf_len) };
    let Ok(req_json) = (unsafe { CStr::from_ptr(req_json_ptr) }).to_str() else {
        return std::ptr::null_mut();
    };
    let Ok(req) = serde_json::from_str::<Type3BatchRedactRequest>(req_json) else {
        return std::ptr::null_mut();
    };
    let Ok(output) = redact_type3_pages_batch(pdf_bytes, &req) else {
        return std::ptr::null_mut();
    };
    let Ok(meta_json) = serde_json::to_string(&output.meta) else {
        return std::ptr::null_mut();
    };
    unsafe {
        *out_meta_json_ptr = into_c_string(meta_json);
    }
    if output.pdf_bytes.is_empty() {
        return std::ptr::null_mut();
    }
    alloc_out_bytes(output.pdf_bytes, out_pdf_len)
}

/// Strips stale `/Type /Pages /Resources` entries left behind by PDFium after page imports.
/// Returns null with `*out_pdf_len = 0` when no scrub is required.
///
/// # Safety
/// `pdf_ptr` must be valid for `pdf_len` bytes, and `out_pdf_len` must be writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_scrub_pages_tree_resources(
    pdf_ptr: *const u8,
    pdf_len: usize,
    out_pdf_len: *mut usize,
) -> *mut u8 {
    if !out_pdf_len.is_null() {
        unsafe { *out_pdf_len = 0 };
    }
    if pdf_ptr.is_null() || pdf_len == 0 || out_pdf_len.is_null() {
        return std::ptr::null_mut();
    }
    let pdf_bytes = unsafe { std::slice::from_raw_parts(pdf_ptr, pdf_len) };
    scrub_pages_tree_resources(pdf_bytes).map_or(std::ptr::null_mut(), |bytes| {
        alloc_out_bytes(bytes, out_pdf_len)
    })
}

/// Runs single-pass post-redaction side-copy scrubbing, annotation/structure-tree cleanup,
/// and location-classified integrity verification. Always writes report JSON to
/// `*out_report_json_ptr` (free via `vellum_rs_free_string`), and returns rewritten PDF bytes
/// (free via `vellum_rs_free_bytes`) only when `ok && changed`.
///
/// # Safety
/// `pdf_ptr` must be valid for `pdf_len` bytes, `req_json_ptr` must be a valid UTF-8 C string,
/// and `out_report_json_ptr` / `out_pdf_len` must be valid writable pointers.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_scrub_and_verify_redacted_pdf(
    pdf_ptr: *const u8,
    pdf_len: usize,
    req_json_ptr: *const c_char,
    out_report_json_ptr: *mut *mut c_char,
    out_pdf_len: *mut usize,
) -> *mut u8 {
    if !out_pdf_len.is_null() {
        unsafe { *out_pdf_len = 0 };
    }
    if !out_report_json_ptr.is_null() {
        unsafe { *out_report_json_ptr = std::ptr::null_mut() };
    }
    if pdf_ptr.is_null()
        || pdf_len == 0
        || req_json_ptr.is_null()
        || out_report_json_ptr.is_null()
        || out_pdf_len.is_null()
    {
        return std::ptr::null_mut();
    }
    let pdf_bytes = unsafe { std::slice::from_raw_parts(pdf_ptr, pdf_len) };
    let Ok(req_json) = (unsafe { CStr::from_ptr(req_json_ptr) }).to_str() else {
        return std::ptr::null_mut();
    };
    let Ok(req) = serde_json::from_str::<PostRedactRequest>(req_json) else {
        return std::ptr::null_mut();
    };
    let output = scrub_and_verify_redacted_pdf(pdf_bytes, &req);
    let Ok(report_json) = serde_json::to_string(&output.report) else {
        return std::ptr::null_mut();
    };
    unsafe {
        *out_report_json_ptr = into_c_string(report_json);
    }
    if output.pdf_bytes.is_empty() {
        return std::ptr::null_mut();
    }
    alloc_out_bytes(output.pdf_bytes, out_pdf_len)
}

#[cfg(test)]
mod tests {
    use std::ffi::CString;
    use std::fmt::Write as _;

    use super::*;
    use crate::{vellum_rs_free_bytes, vellum_rs_free_string};

    #[test]
    fn ffi_handles_batch_and_fallback_cleanly() {
        let cmap = "/CIDInit /ProcSet findresource begin\n1 begincodespacerange <00> <FF> endcodespacerange\n2 beginbfchar\n<01> <004B>\n<02> <0053>\nendbfchar\nendcmap";
        let content = "BT /F1 20 Tf 20 100 Td <0102> Tj ET";
        let proc_s = "750 0 0 0 750 750 d1 0 0 750 750 re f";
        let objs = [
            "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>".to_string(),
            format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len()),
            "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 750 750] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /g1 6 0 R /g2 6 0 R >> /Encoding << /Type /Encoding /Differences [1 /g1 /g2] >> /FirstChar 1 /LastChar 2 /Widths [750 750] /ToUnicode 7 0 R >>".to_string(),
            format!("<< /Length {} >>\nstream\n{proc_s}\nendstream", proc_s.len()),
            format!("<< /Length {} >>\nstream\n{cmap}\nendstream", cmap.len()),
        ];
        let mut pdf = String::from("%PDF-1.4\n");
        let mut offs = Vec::new();
        for (i, body) in objs.iter().enumerate() {
            offs.push(format!("{:010} 00000 n \n", pdf.len()));
            let _ = write!(pdf, "{} 0 obj\n{body}\nendobj\n", i + 1);
        }
        let xref = pdf.len();
        let _ = write!(pdf, "xref\n0 {}\n0000000000 65535 f \n", objs.len() + 1);
        for o in offs {
            pdf.push_str(&o);
        }
        let _ = write!(
            pdf,
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            objs.len() + 1
        );
        let pdf_bytes = pdf.into_bytes();
        let req = CString::new(r#"{"targets":[{"pageIndex":0,"boxes":[{"left":34,"bottom":90,"right":54,"top":120}],"pageTokens":["S"]}]}"#).expect("req");
        let mut meta_ptr: *mut c_char = std::ptr::null_mut();
        let mut out_len: usize = 0;
        unsafe {
            let out_ptr = vellum_rs_redact_type3_pages_batch(
                pdf_bytes.as_ptr(),
                pdf_bytes.len(),
                req.as_ptr(),
                &raw mut meta_ptr,
                &raw mut out_len,
            );
            assert!(!meta_ptr.is_null());
            assert!(!out_ptr.is_null());
            assert!(out_len > 0);
            let meta = CStr::from_ptr(meta_ptr).to_str().expect("utf8");
            assert!(meta.contains("\"pageIndex\":0"));
            assert!(meta.contains("\"removedCount\":1"));
            vellum_rs_free_string(meta_ptr);
            vellum_rs_free_bytes(out_ptr, out_len);
        }
    }

    #[test]
    fn ffi_scrubs_and_verifies_redacted_pdf() {
        let pdf = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Alt (SECRET99) >>\nendobj\n4 0 obj\n<< /Author (SECRET99) >>\nendobj\nxref\n0 5\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n0000000201 00000 n \ntrailer\n<< /Size 5 /Root 1 0 R /Info 4 0 R >>\nstartxref\n240\n%%EOF\n";
        let req = CString::new(r#"{"scrubSideCopies":true,"redactedTokens":["SECRET99"],"verifyIntegrity":true,"verifyTerms":["SECRET99"]}"#).expect("req");
        let mut rep_ptr: *mut c_char = std::ptr::null_mut();
        let mut out_len: usize = 0;
        unsafe {
            let out_ptr = vellum_rs_scrub_and_verify_redacted_pdf(
                pdf.as_ptr(),
                pdf.len(),
                req.as_ptr(),
                &raw mut rep_ptr,
                &raw mut out_len,
            );
            assert!(!rep_ptr.is_null());
            assert!(!out_ptr.is_null());
            assert!(out_len > 0);
            let rep = CStr::from_ptr(rep_ptr).to_str().expect("utf8");
            assert!(rep.contains("\"ok\":true"));
            assert!(rep.contains("\"changed\":true"));
            assert!(rep.contains("\"leakedTerms\":[]"));
            vellum_rs_free_string(rep_ptr);
            vellum_rs_free_bytes(out_ptr, out_len);
        }
    }
}
