use std::ffi::CStr;
use std::os::raw::c_char;

use vellum_core::{parse_docx_stream_xml, parse_docx_xml, parse_hwpx_xml, parse_pptx_stream_xml};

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

/// Streams DOCX `word/document.xml` into a JSON-serialized `DocxStreamDocument`.
///
/// # Safety
/// If non-null, `title_ptr` and `xml_ptr` must be valid NUL-terminated UTF-8 C strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_parse_docx_stream_xml(
    title_ptr: *const c_char,
    xml_ptr: *const c_char,
) -> *mut c_char {
    if title_ptr.is_null() || xml_ptr.is_null() {
        return std::ptr::null_mut();
    }
    let Ok(title) = (unsafe { CStr::from_ptr(title_ptr) }).to_str() else {
        return std::ptr::null_mut();
    };
    let Ok(xml) = (unsafe { CStr::from_ptr(xml_ptr) }).to_str() else {
        return std::ptr::null_mut();
    };
    match parse_docx_stream_xml(title, xml)
        .ok()
        .and_then(|doc| serde_json::to_string(&doc).ok())
    {
        Some(json) => into_c_string(json),
        None => std::ptr::null_mut(),
    }
}

/// Streams PPTX `ppt/slides/slide*.xml` into a JSON-serialized `PptxStreamSlide`.
///
/// # Safety
/// If non-null, `xml_ptr` must be a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_parse_pptx_slide_xml(
    slide_index: u32,
    xml_ptr: *const c_char,
) -> *mut c_char {
    if xml_ptr.is_null() {
        return std::ptr::null_mut();
    }
    let Ok(xml) = (unsafe { CStr::from_ptr(xml_ptr) }).to_str() else {
        return std::ptr::null_mut();
    };
    match parse_pptx_stream_xml(slide_index, xml)
        .ok()
        .and_then(|slide| serde_json::to_string(&slide).ok())
    {
        Some(json) => into_c_string(json),
        None => std::ptr::null_mut(),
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

    #[test]
    fn streaming_ooxml_ffi_roundtrips_docx_and_pptx() {
        let docx_title = CString::new("doc.docx").expect("title");
        let docx_xml = CString::new(
            r"<w:document><w:body><w:p><w:r><w:t>문서 본문</w:t></w:r></w:p></w:body></w:document>",
        )
        .expect("docx");
        let pptx_xml = CString::new(
            r"<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>발표</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>",
        )
        .expect("pptx");

        unsafe {
            let docx_ptr = vellum_rs_parse_docx_stream_xml(docx_title.as_ptr(), docx_xml.as_ptr());
            assert!(!docx_ptr.is_null());
            let docx_json = CStr::from_ptr(docx_ptr).to_str().expect("docx json");
            assert!(docx_json.contains("문서 본문"));
            vellum_rs_free_string(docx_ptr);

            let pptx_ptr = vellum_rs_parse_pptx_slide_xml(0, pptx_xml.as_ptr());
            assert!(!pptx_ptr.is_null());
            let pptx_json = CStr::from_ptr(pptx_ptr).to_str().expect("pptx json");
            assert!(pptx_json.contains("발표"));
            vellum_rs_free_string(pptx_ptr);
        }
    }
}
