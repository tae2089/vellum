use std::ffi::CStr;
use std::os::raw::c_char;

use vellum_core::{
    Annotation, AnnotationStore, export_xfdf_with_page_sizes, import_xfdf_with_page_sizes,
};

use crate::into_c_string;

fn parse_page_sizes_json(ptr: *const c_char) -> Vec<(f32, f32)> {
    if ptr.is_null() {
        return Vec::new();
    }
    let Ok(raw) = (unsafe { CStr::from_ptr(ptr) }).to_str() else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<[f32; 2]>>(raw)
        .unwrap_or_default()
        .into_iter()
        .map(|[w, h]| (w, h))
        .collect()
}

pub(super) fn import_annotations(
    store: &mut AnnotationStore,
    annotations: Vec<Annotation>,
    replace: bool,
) -> i32 {
    let Ok(count) = i32::try_from(annotations.len()) else {
        return -1;
    };
    let result = if replace {
        store.try_replace_all(annotations)
    } else {
        store.try_merge_all(annotations)
    };
    result.map_or(-1, |()| count)
}

/// Imports an XFDF XML string using per-page PDF dimensions (`[[w,h], ...]`).
/// Merges into existing annotations unless `replace != 0`.
/// Returns imported annotation count (`>= 0`) or `-1` on error.
///
/// # Safety
/// If non-null, `store` must be valid from `vellum_rs_store_create`, and string pointers
/// must be valid NUL-terminated UTF-8 C strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_store_import_xfdf_with_page_sizes(
    store: *mut AnnotationStore,
    xfdf_ptr: *const c_char,
    page_sizes_json_ptr: *const c_char,
    replace: i32,
) -> i32 {
    if store.is_null() || xfdf_ptr.is_null() {
        return -1;
    }
    let store = unsafe { &mut *store };
    let Ok(xml) = (unsafe { CStr::from_ptr(xfdf_ptr) }).to_str() else {
        return -1;
    };
    let page_sizes = parse_page_sizes_json(page_sizes_json_ptr);
    let Ok(report) = import_xfdf_with_page_sizes(xml, &page_sizes) else {
        return -1;
    };
    import_annotations(store, report.annotations, replace != 0)
}

/// Exports all annotations in `store` as XFDF XML in PDF bottom-left pt coords using `[[w,h], ...]`.
///
/// # Safety
/// If non-null, `store` must be valid from `vellum_rs_store_create`, and `page_sizes_json_ptr`
/// must be a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_store_export_xfdf_with_page_sizes(
    store: *const AnnotationStore,
    page_sizes_json_ptr: *const c_char,
) -> *mut c_char {
    if store.is_null() {
        return std::ptr::null_mut();
    }
    let store = unsafe { &*store };
    let page_sizes = parse_page_sizes_json(page_sizes_json_ptr);
    into_c_string(export_xfdf_with_page_sizes(store.list(), &page_sizes))
}

/// Remaps annotation coordinates and undo/redo history after rotating a page CW by `delta_degrees`.
///
/// # Safety
/// If non-null, `store` must be a valid pointer returned by `vellum_rs_store_create`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_store_remap_rotate_page(
    store: *mut AnnotationStore,
    page_index: u32,
    delta_degrees: u32,
) -> i32 {
    if store.is_null() {
        return 0;
    }
    let store = unsafe { &mut *store };
    let deg = u16::try_from(delta_degrees % 360).unwrap_or(0);
    store.remap_for_rotate_page(page_index, deg);
    1
}
