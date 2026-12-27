use std::ffi::{CStr, c_char};
use vellum_core::AnnotationStore;

/// Appends the embedded annotations of merged pages without creating user commands.
///
/// # Safety
/// The caller supplies a uniquely borrowed live store and a NUL-terminated JSON string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vellum_rs_store_append_pages(
    store: *mut AnnotationStore,
    json: *const c_char,
) -> i32 {
    if store.is_null() || json.is_null() {
        return 0;
    }
    let Ok(batch) =
        serde_json::from_slice::<AnnotationStore>(unsafe { CStr::from_ptr(json) }.to_bytes())
    else {
        return 0;
    };
    i32::from(
        unsafe { &mut *store }
            .append_page_annotations(batch.list().to_vec())
            .is_ok(),
    )
}
