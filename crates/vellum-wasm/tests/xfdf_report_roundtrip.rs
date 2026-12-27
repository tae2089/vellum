use std::ffi::{CStr, CString};
use std::os::raw::c_char;

use serde_json::Value;
use vellum_wasm::{
    vellum_rs_free_string, vellum_rs_store_add_json, vellum_rs_store_create,
    vellum_rs_store_destroy, vellum_rs_store_export_json, vellum_rs_store_export_xfdf,
    vellum_rs_store_export_xfdf_with_page_sizes, vellum_rs_store_import_xfdf_report_json,
};

unsafe fn take_string(ptr: *mut c_char) -> String {
    assert!(!ptr.is_null());
    let text = unsafe { CStr::from_ptr(ptr) }
        .to_str()
        .expect("utf8")
        .to_string();
    unsafe { vellum_rs_free_string(ptr) };
    text
}

#[test]
fn wasm_import_xfdf_report_json_and_export_sanitization() {
    let store = vellum_rs_store_create();
    let seed = CString::new(
        r#"{"id":"seed-1","pageIndex":0,"rect":{"x":0.1,"y":0.1,"width":0.2,"height":0.1},"color":{"r":255,"g":235,"b":59,"a":255},"author":null,"createdAt":null,"kind":{"type":"note","contents":"a\u0000b\u000bc"}}"#,
    )
    .expect("seed c string");

    unsafe {
        let added = take_string(vellum_rs_store_add_json(store, seed.as_ptr()));
        assert_eq!(added, "seed-1");

        let exported = take_string(vellum_rs_store_export_xfdf(store));
        assert!(exported.contains("<contents>abc</contents>"));

        let page_dims = CString::new("[[612,792],[612,792]]").expect("sizes");
        let sized_xml = take_string(vellum_rs_store_export_xfdf_with_page_sizes(
            store,
            page_dims.as_ptr(),
        ));
        assert!(sized_xml.contains("<contents>abc</contents>"));

        let xfdf = CString::new(
            r#"<xfdf><annots>
              <circle page="0" rect="100,600,200,700" />
              <highlight page="0" rect="100,600,200,620" coords="100,620,200,620,100,600,200,600"><contents>hl note</contents></highlight>
              <text page="0" name="d-bad" rect="100,500,200,520" creationdate="D:20250615093000+9"><contents>ok</contents></text>
              <text page="9" name="oob" rect="100,500,200,520"><contents>skip</contents></text>
            </annots></xfdf>"#,
        )
        .expect("xfdf");
        let report_raw = take_string(vellum_rs_store_import_xfdf_report_json(
            store,
            xfdf.as_ptr(),
            page_dims.as_ptr(),
            0,
            -1,
        ));
        let json: Value = serde_json::from_str(&report_raw).expect("json");
        assert_eq!(json["ok"], true);
        assert_eq!(json["count"], 2);
        assert_eq!(json["invalidDateCount"], 1);
        assert_eq!(json["droppedContentsCount"], 1);
        assert_eq!(json["unsupportedTypes"]["circle"], 1);

        // Parse failure preserves existing annotations in store.
        let bad = CString::new("<bad/>").expect("bad");
        let failure_raw = take_string(vellum_rs_store_import_xfdf_report_json(
            store,
            bad.as_ptr(),
            page_dims.as_ptr(),
            1,
            -1,
        ));
        let failure_json: Value = serde_json::from_str(&failure_raw).expect("err json");
        assert_eq!(failure_json["ok"], false);

        let stored_raw = take_string(vellum_rs_store_export_json(store));
        let stored: Vec<Value> = serde_json::from_str(&stored_raw).expect("list json");
        assert_eq!(stored.len(), 3);

        vellum_rs_store_destroy(store);
    }
}
