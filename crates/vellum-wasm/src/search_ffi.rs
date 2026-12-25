use std::ffi::CStr;
use std::os::raw::c_char;

use vellum_core::{IndexedSearchQuery, SearchIndex};

use crate::into_c_string;

#[unsafe(no_mangle)]
pub extern "C" fn vellum_rs_index_create() -> *mut SearchIndex {
    Box::into_raw(Box::new(SearchIndex::new()))
}

/// Destroys a `SearchIndex` previously created by `vellum_rs_index_create`.
///
/// # Safety
/// `index` must be null or a valid, uniquely owned pointer from `vellum_rs_index_create`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_index_destroy(index: *mut SearchIndex) {
    if !index.is_null() {
        unsafe {
            let _ = Box::from_raw(index);
        }
    }
}

/// Clears all indexed pages and bigrams in `index`.
///
/// # Safety
/// If non-null, `index` must be a valid, uniquely accessible pointer from `vellum_rs_index_create`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_index_clear(index: *mut SearchIndex) {
    if !index.is_null() {
        let index = unsafe { &mut *index };
        index.clear();
    }
}

/// Indexes or replaces text for `page_index` inside `index`. Returns `1` on success, `0` otherwise.
///
/// # Safety
/// If non-null, `index` must be a valid, uniquely accessible pointer from `vellum_rs_index_create`,
/// and `text_ptr` must be a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_index_set_page(
    index: *mut SearchIndex,
    page_index: u32,
    text_ptr: *const c_char,
) -> i32 {
    if index.is_null() || text_ptr.is_null() {
        return 0;
    }
    let index = unsafe { &mut *index };
    let Ok(text) = (unsafe { CStr::from_ptr(text_ptr) }).to_str() else {
        return 0;
    };
    index.set_page(page_index, text.to_string());
    1
}

/// Runs a JSON `IndexedSearchQuery` against `index` and returns a JSON array of `TextMatchRange`.
///
/// # Safety
/// If non-null, `index` must be a valid pointer from `vellum_rs_index_create` with no concurrent
/// mutable access, and `query_json_ptr` must be a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_index_search_json(
    index: *const SearchIndex,
    query_json_ptr: *const c_char,
) -> *mut c_char {
    if index.is_null() || query_json_ptr.is_null() {
        return std::ptr::null_mut();
    }
    let index = unsafe { &*index };
    let Ok(raw_json) = (unsafe { CStr::from_ptr(query_json_ptr) }).to_str() else {
        return std::ptr::null_mut();
    };
    let Ok(query) = serde_json::from_str::<IndexedSearchQuery>(raw_json) else {
        return std::ptr::null_mut();
    };
    let hits = index.search(&query);
    match serde_json::to_string(&hits) {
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
    fn search_index_ffi_roundtrip() {
        let index = vellum_rs_index_create();
        let text = CString::new("Vellum 한글 검색 2026-12-24 token").expect("text");
        let query = CString::new(r#"{"query":"\\d{4}-\\d{2}-\\d{2}","regex":true}"#).expect("q");
        let simple =
            CString::new(r#"{"query":"\\d\\d\\d\\d-\\d\\d-\\d\\d","regex":true}"#).expect("q");

        unsafe {
            assert_eq!(vellum_rs_index_set_page(index, 2, text.as_ptr()), 1);

            let quant_ptr = vellum_rs_index_search_json(index, query.as_ptr());
            let quant_json = CStr::from_ptr(quant_ptr).to_str().expect("json");
            assert!(quant_json.contains("\"pageIndex\":2"));
            assert!(quant_json.contains("2026-12-24"));
            vellum_rs_free_string(quant_ptr);

            let hit_ptr = vellum_rs_index_search_json(index, simple.as_ptr());
            let hit_json = CStr::from_ptr(hit_ptr).to_str().expect("json");
            assert!(hit_json.contains("\"pageIndex\":2"));
            assert!(hit_json.contains("2026-12-24"));
            vellum_rs_free_string(hit_ptr);

            vellum_rs_index_clear(index);
            vellum_rs_index_destroy(index);
        }
    }
}
