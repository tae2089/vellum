use std::ffi::{CStr, CString};
use std::os::raw::c_char;

use vellum_core::{Annotation, AnnotationStore, ENGINE_VERSION, export_xfdf};

fn into_c_string(s: String) -> *mut c_char {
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

/// Parses a JSON annotation and adds it to `store`, returning the assigned ID as a C string.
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
    into_c_string(store.add(annotation))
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
    into_c_string(export_xfdf(store.list()))
}
