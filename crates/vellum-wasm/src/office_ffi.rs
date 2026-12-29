use std::ffi::CStr;
use std::os::raw::c_char;

use vellum_core::{parse_docx_xml, parse_hwpx_xml};

use crate::into_c_string;

/// Parses HWPX or DOCX XML into a JSON-serialized `OfficeDocumentIr`.
///
/// # Safety
/// If non-null, `format_ptr`, `title_ptr`, and `xml_ptr` must be valid NUL-terminated UTF-8 C strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_parse_office_xml(
    format_ptr: *const c_char,
    title_ptr: *const c_char,
    xml_ptr: *const c_char,
) -> *mut c_char {
    if format_ptr.is_null() || title_ptr.is_null() || xml_ptr.is_null() {
        return std::ptr::null_mut();
    }
    let Ok(format) = (unsafe { CStr::from_ptr(format_ptr) }).to_str() else {
        return std::ptr::null_mut();
    };
    let Ok(title) = (unsafe { CStr::from_ptr(title_ptr) }).to_str() else {
        return std::ptr::null_mut();
    };
    let Ok(xml) = (unsafe { CStr::from_ptr(xml_ptr) }).to_str() else {
        return std::ptr::null_mut();
    };

    let ir = match format.to_ascii_lowercase().as_str() {
        "hwpx" => parse_hwpx_xml(title, xml),
        "docx" => parse_docx_xml(title, xml),
        _ => return std::ptr::null_mut(),
    };
    match serde_json::to_string(&ir) {
        Ok(json) => into_c_string(json),
        Err(_) => std::ptr::null_mut(),
    }
}

#[cfg(test)]
mod tests {
    use std::ffi::CString;

    use super::*;
    use crate::vellum_rs_free_string;

    #[test]
    fn office_ffi_roundtrips_hwpx_and_rejects_unknown_format() {
        let fmt_hwpx = CString::new("hwpx").expect("fmt");
        let title = CString::new("report.hwpx").expect("title");
        let xml = CString::new("<hp:p><hp:run><hp:t>테스트</hp:t></hp:run></hp:p>").expect("xml");
        let bad_fmt = CString::new("pdf").expect("bad");

        unsafe {
            assert!(
                vellum_rs_parse_office_xml(bad_fmt.as_ptr(), title.as_ptr(), xml.as_ptr())
                    .is_null()
            );

            let out_ptr =
                vellum_rs_parse_office_xml(fmt_hwpx.as_ptr(), title.as_ptr(), xml.as_ptr());
            assert!(!out_ptr.is_null());
            let json = CStr::from_ptr(out_ptr).to_str().expect("json");
            assert!(json.contains("\"format\":\"hwpx\""));
            assert!(json.contains("테스트"));
            vellum_rs_free_string(out_ptr);
        }
    }
}
