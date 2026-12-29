//! C ABI FFI bridge for `vellum_core.wasm`.
//!
//! Panic strategy (#952): workspace release builds set `panic = "abort"` and
//! `overflow-checks = true` so unexpected panics or integer overflows never unwind
//! across the C ABI boundary. Dedicated Web Workers surface WASM traps as
//! `VellumError("WASM_LOAD_FAILED" | ...)` and can recreate the worker instance cleanly.

use std::ffi::{CStr, CString};
use std::os::raw::c_char;

use vellum_core::{Annotation, AnnotationStore, ENGINE_VERSION, export_xfdf, import_xfdf};

mod append_ffi;
pub use append_ffi::*;
mod binary_ffi;
mod compute_ffi;
mod docx_ffi;
mod model3d_ffi;
mod office_ffi;
mod pptx_ffi;
mod search_ffi;
mod security_ffi;
mod type3_redact_ffi;
mod xfdf_ffi;
mod xlsx_ffi;
pub use binary_ffi::*;
pub use compute_ffi::*;
pub use docx_ffi::{vellum_rs_parse_docx_archive, vellum_rs_parse_docx_archive_bin};
pub use model3d_ffi::{
    vellum_rs_model3d_free, vellum_rs_model3d_free_frame, vellum_rs_model3d_parse_handle,
    vellum_rs_model3d_render_rgba, vellum_rs_model3d_upload,
};
pub use office_ffi::vellum_rs_parse_office_xml;
pub use pptx_ffi::{vellum_rs_parse_pptx_archive, vellum_rs_parse_pptx_archive_bin};
pub use search_ffi::{
    vellum_rs_index_clear, vellum_rs_index_create, vellum_rs_index_destroy,
    vellum_rs_index_search_json, vellum_rs_index_set_page,
};
pub use security_ffi::{
    vellum_rs_redact_content_stream, vellum_rs_validate_pdf_compliance,
    vellum_rs_verify_pdf_signatures, vellum_rs_verify_pdf_signatures_with_options,
};
pub use type3_redact_ffi::{
    vellum_rs_redact_type3_pages_batch, vellum_rs_scrub_and_verify_redacted_pdf,
    vellum_rs_scrub_pages_tree_resources,
};
pub use xfdf_ffi::{
    vellum_rs_store_export_xfdf_with_page_sizes, vellum_rs_store_import_xfdf_report_json,
    vellum_rs_store_import_xfdf_with_page_sizes, vellum_rs_store_remap_rotate_page,
};
pub use xlsx_ffi::{vellum_rs_parse_xlsx_workbook, vellum_rs_parse_xlsx_workbook_bin};

pub(crate) fn into_c_string(s: String) -> *mut c_char {
    CString::new(s).unwrap_or_default().into_raw()
}

#[unsafe(no_mangle)]
pub extern "C" fn vellum_rs_version() -> *mut c_char {
    into_c_string(ENGINE_VERSION.to_string())
}

/// Frees a C string previously allocated by this library.
///
/// # Safety
/// `ptr` must be either null or a pointer previously returned by a `vellum_rs_*`
/// function that transfers ownership of a `CString`, and it must not be freed twice.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_free_string(ptr: *mut c_char) {
    if !ptr.is_null() {
        unsafe {
            let _ = CString::from_raw(ptr);
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn vellum_rs_store_create() -> *mut AnnotationStore {
    Box::into_raw(Box::new(AnnotationStore::new()))
}

/// Destroys an `AnnotationStore` previously created by `vellum_rs_store_create`.
///
/// # Safety
/// `store` must be either null or a valid pointer returned by `vellum_rs_store_create`,
/// must have no active references, and must not be destroyed twice.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_store_destroy(store: *mut AnnotationStore) {
    if !store.is_null() {
        unsafe {
            let _ = Box::from_raw(store);
        }
    }
}

/// Adds a JSON annotation and returns its assigned ID, or null on a parse or store error.
///
/// # Safety
/// If non-null, `store` must be a valid, uniquely accessible pointer from
/// `vellum_rs_store_create`, and `json_ptr` must be a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_store_add_json(
    store: *mut AnnotationStore,
    json_ptr: *const c_char,
) -> *mut c_char {
    if store.is_null() || json_ptr.is_null() {
        return std::ptr::null_mut();
    }
    let store = unsafe { &mut *store };
    let Ok(raw_json) = (unsafe { CStr::from_ptr(json_ptr) }).to_str() else {
        return std::ptr::null_mut();
    };
    let Ok(annotation) = serde_json::from_str::<Annotation>(raw_json) else {
        return std::ptr::null_mut();
    };
    store
        .try_add(annotation)
        .map_or(std::ptr::null_mut(), into_c_string)
}

/// Removes an annotation by ID from `store`, returning `1` if removed or `0` otherwise.
///
/// # Safety
/// If non-null, `store` must be a valid, uniquely accessible pointer from
/// `vellum_rs_store_create`, and `id_ptr` must be a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_store_remove(
    store: *mut AnnotationStore,
    id_ptr: *const c_char,
) -> i32 {
    if store.is_null() || id_ptr.is_null() {
        return 0;
    }
    let store = unsafe { &mut *store };
    let Ok(id) = (unsafe { CStr::from_ptr(id_ptr) }).to_str() else {
        return 0;
    };
    i32::from(store.remove(id))
}

/// Updates a JSON annotation. Returns `1` on success, `0` for a missing ID, or `-1` on error.
///
/// # Safety
/// If non-null, `store` must be a valid, uniquely accessible pointer from
/// `vellum_rs_store_create`, and `json_ptr` must be a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_store_update_json(
    store: *mut AnnotationStore,
    json_ptr: *const c_char,
) -> i32 {
    if store.is_null() || json_ptr.is_null() {
        return -1;
    }
    let store = unsafe { &mut *store };
    let Ok(raw_json) = (unsafe { CStr::from_ptr(json_ptr) }).to_str() else {
        return -1;
    };
    let Ok(annotation) = serde_json::from_str::<Annotation>(raw_json) else {
        return -1;
    };
    store.try_update(annotation).map_or(-1, i32::from)
}

/// Clears all annotations in `store` as a single undoable command, returning `1` if changed.
///
/// # Safety
/// If non-null, `store` must be a valid, uniquely accessible pointer from
/// `vellum_rs_store_create`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_store_clear(store: *mut AnnotationStore) -> i32 {
    if store.is_null() {
        return 0;
    }
    let store = unsafe { &mut *store };
    i32::from(store.clear())
}

/// Remaps annotation page indices and undo/redo history after deleting a page.
///
/// # Safety
/// If non-null, `store` must be a valid, uniquely accessible pointer from
/// `vellum_rs_store_create`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_store_remap_delete_page(
    store: *mut AnnotationStore,
    deleted_page_index: u32,
) -> i32 {
    if store.is_null() {
        return 0;
    }
    let store = unsafe { &mut *store };
    store.remap_for_delete_page(deleted_page_index);
    1
}

/// Remaps annotation page indices and undo/redo history after moving a page.
///
/// # Safety
/// If non-null, `store` must be a valid, uniquely accessible pointer from
/// `vellum_rs_store_create`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_store_remap_move_page(
    store: *mut AnnotationStore,
    from_index: u32,
    to_index: u32,
) -> i32 {
    if store.is_null() {
        return 0;
    }
    let store = unsafe { &mut *store };
    store.remap_for_move_page(from_index, to_index);
    1
}

/// Undoes the last mutation in `store`, returning `1` if state changed or `0` otherwise.
///
/// # Safety
/// If non-null, `store` must be a valid, uniquely accessible pointer from
/// `vellum_rs_store_create`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_store_undo(store: *mut AnnotationStore) -> i32 {
    if store.is_null() {
        return 0;
    }
    let store = unsafe { &mut *store };
    i32::from(store.undo())
}

/// Redoes the last undone mutation in `store`, returning `1` if state changed or `0` otherwise.
///
/// # Safety
/// If non-null, `store` must be a valid, uniquely accessible pointer from
/// `vellum_rs_store_create`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_store_redo(store: *mut AnnotationStore) -> i32 {
    if store.is_null() {
        return 0;
    }
    let store = unsafe { &mut *store };
    i32::from(store.redo())
}

/// Returns `1` if `store` has an undoable mutation, or `0` otherwise.
///
/// # Safety
/// If non-null, `store` must be a valid pointer returned by `vellum_rs_store_create`
/// with no concurrent mutable access.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_store_can_undo(store: *const AnnotationStore) -> i32 {
    if store.is_null() {
        return 0;
    }
    let store = unsafe { &*store };
    i32::from(store.can_undo())
}

/// Returns `1` if `store` has a redoable mutation, or `0` otherwise.
///
/// # Safety
/// If non-null, `store` must be a valid pointer returned by `vellum_rs_store_create`
/// with no concurrent mutable access.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_store_can_redo(store: *const AnnotationStore) -> i32 {
    if store.is_null() {
        return 0;
    }
    let store = unsafe { &*store };
    i32::from(store.can_redo())
}

/// Merges imported XFDF annotations into `store`.
/// Returns the imported annotation count (`>= 0`), or `-1` on a parse or store error.
///
/// # Safety
/// If non-null, `store` must be a valid, uniquely accessible pointer from
/// `vellum_rs_store_create`, and `xfdf_ptr` must be a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_store_import_xfdf(
    store: *mut AnnotationStore,
    xfdf_ptr: *const c_char,
) -> i32 {
    if store.is_null() || xfdf_ptr.is_null() {
        return -1;
    }
    let store = unsafe { &mut *store };
    let Ok(xml) = (unsafe { CStr::from_ptr(xfdf_ptr) }).to_str() else {
        return -1;
    };
    let Ok(annotations) = import_xfdf(xml) else {
        return -1;
    };
    xfdf_ffi::import_annotations(store, annotations, false)
}

/// Merges imported XFDF annotations into `store` using explicit page dimensions.
/// Returns the imported annotation count (`>= 0`), or `-1` on a parse or store error.
///
/// # Safety
/// If non-null, `store` must be a valid pointer from `vellum_rs_store_create`, and `xfdf_ptr`
/// must be a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_store_import_xfdf_with_page_size(
    store: *mut AnnotationStore,
    xfdf_ptr: *const c_char,
    page_width: f32,
    page_height: f32,
) -> i32 {
    if store.is_null() || xfdf_ptr.is_null() {
        return -1;
    }
    let store = unsafe { &mut *store };
    let Ok(xml) = (unsafe { CStr::from_ptr(xfdf_ptr) }).to_str() else {
        return -1;
    };
    let Ok(report) = vellum_core::import_xfdf_with_page_size(xml, page_width, page_height) else {
        return -1;
    };
    xfdf_ffi::import_annotations(store, report.annotations, false)
}

/// Exports all annotations in `store` as a JSON C string.
///
/// # Safety
/// If non-null, `store` must be a valid pointer returned by `vellum_rs_store_create`
/// with no concurrent mutable access.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_store_export_json(store: *const AnnotationStore) -> *mut c_char {
    if store.is_null() {
        return std::ptr::null_mut();
    }
    let store = unsafe { &*store };
    match store.to_json() {
        Ok(json) => into_c_string(json),
        Err(_) => std::ptr::null_mut(),
    }
}

/// Exports all annotations in `store` as an XFDF C string.
///
/// # Safety
/// If non-null, `store` must be a valid pointer returned by `vellum_rs_store_create`
/// with no concurrent mutable access.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_store_export_xfdf(store: *const AnnotationStore) -> *mut c_char {
    if store.is_null() {
        return std::ptr::null_mut();
    }
    let store = unsafe { &*store };
    xfdf_ffi::into_export_c_string(export_xfdf(store.list()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ffi_lifecycle_history_and_xfdf_roundtrip() {
        let store = vellum_rs_store_create();
        let raw = r#"{"id":"n1","pageIndex":0,"rect":{"x":0.1,"y":0.2,"width":0.3,"height":0.1},"color":{"r":255,"g":235,"b":59,"a":255},"author":null,"createdAt":null,"kind":{"type":"note","contents":"한글 메모"}}"#;
        let json_c = CString::new(raw).expect("valid c string");

        unsafe {
            assert_eq!(vellum_rs_store_can_undo(store), 0);
            let id_ptr = vellum_rs_store_add_json(store, json_c.as_ptr());
            assert!(!id_ptr.is_null());
            assert_eq!(CStr::from_ptr(id_ptr).to_str().expect("utf8"), "n1");
            vellum_rs_free_string(id_ptr);

            assert_eq!(vellum_rs_store_can_undo(store), 1);
            assert_eq!(vellum_rs_store_undo(store), 1);
            assert_eq!(vellum_rs_store_can_redo(store), 1);
            assert_eq!(vellum_rs_store_redo(store), 1);

            let xfdf_ptr = vellum_rs_store_export_xfdf(store);
            let xfdf_xml = CStr::from_ptr(xfdf_ptr).to_str().expect("xfdf").to_string();
            vellum_rs_free_string(xfdf_ptr);

            let id_to_remove = CString::new("n1").expect("id");
            assert_eq!(vellum_rs_store_remove(store, id_to_remove.as_ptr()), 1);
            assert_eq!(vellum_rs_store_clear(store), 0);

            let xfdf_c = CString::new(xfdf_xml).expect("xfdf c");
            assert_eq!(vellum_rs_store_import_xfdf(store, xfdf_c.as_ptr()), 1);

            let exported_ptr = vellum_rs_store_export_json(store);
            let exported = CStr::from_ptr(exported_ptr).to_str().expect("json");
            assert!(exported.contains("한글 메모"));
            vellum_rs_free_string(exported_ptr);

            let bad = CString::new("<bad/>").expect("bad");
            assert_eq!(vellum_rs_store_import_xfdf(store, bad.as_ptr()), -1);

            vellum_rs_store_destroy(store);
        }
    }
}
