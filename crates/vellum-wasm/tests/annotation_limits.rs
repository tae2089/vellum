use std::ffi::{CStr, CString};
use std::fmt::Write;

use vellum_core::AnnotationStore;
use vellum_core::annotation::{MAX_ANNOTATIONS, MAX_TOTAL_IMAGE_BYTES, MAX_UNDO_HISTORY};
use vellum_core::image_url::MAX_ANNOTATION_IMAGE_DATA_URL_LEN;
use vellum_wasm::{
    vellum_rs_free_string, vellum_rs_store_add_json, vellum_rs_store_can_redo,
    vellum_rs_store_create, vellum_rs_store_destroy, vellum_rs_store_export_json,
    vellum_rs_store_import_xfdf, vellum_rs_store_import_xfdf_with_page_size,
    vellum_rs_store_import_xfdf_with_page_sizes, vellum_rs_store_redo, vellum_rs_store_undo,
    vellum_rs_store_update_json,
};

// Exercise the same C API as the Worker, including ownership of returned strings.
struct Store(*mut AnnotationStore);

impl Drop for Store {
    fn drop(&mut self) {
        unsafe { vellum_rs_store_destroy(self.0) };
    }
}

impl Store {
    fn new() -> Self {
        Self(vellum_rs_store_create())
    }

    fn add(&mut self, json: &CStr) -> bool {
        let id = unsafe { vellum_rs_store_add_json(self.0, json.as_ptr()) };
        if id.is_null() {
            return false;
        }
        unsafe { vellum_rs_free_string(id) };
        true
    }

    fn update(&mut self, json: &CStr) -> i32 {
        unsafe { vellum_rs_store_update_json(self.0, json.as_ptr()) }
    }

    fn export(&self) -> Vec<u8> {
        let ptr = unsafe { vellum_rs_store_export_json(self.0) };
        assert!(!ptr.is_null());
        let bytes = unsafe { CStr::from_ptr(ptr) }.to_bytes().to_vec();
        unsafe { vellum_rs_free_string(ptr) };
        bytes
    }

    fn import(&mut self, xml: &CStr, replace: bool) -> i32 {
        unsafe {
            vellum_rs_store_import_xfdf_with_page_sizes(
                self.0,
                xml.as_ptr(),
                c"[[612,792]]".as_ptr(),
                i32::from(replace),
            )
        }
    }

    fn undo(&mut self) -> i32 {
        unsafe { vellum_rs_store_undo(self.0) }
    }

    fn redo(&mut self) -> i32 {
        unsafe { vellum_rs_store_redo(self.0) }
    }
}

fn annotation(id: &str, kind: &str) -> CString {
    CString::new(format!(
        r#"{{"id":"{id}","pageIndex":0,"rect":{{"x":0.1,"y":0.2,"width":0.3,"height":0.1}},
        "color":{{"r":30,"g":40,"b":50,"a":255}},"kind":{kind}}}"#
    ))
    .expect("synthetic annotation")
}

fn note(id: &str, value: usize) -> CString {
    annotation(
        id,
        &format!(r#"{{"type":"note","contents":"note {value}"}}"#),
    )
}

fn notes(count: usize) -> CString {
    let mut xml = String::from("<xfdf><annots>");
    for i in 0..count {
        write!(xml, r#"<text name="n{i}" page="0" rect="10,20,30,40"/>"#).expect("write fixture");
    }
    xml.push_str("</annots></xfdf>");
    CString::new(xml).expect("synthetic XFDF")
}

#[test]
fn additions_and_all_xfdf_entry_points_preserve_the_store_on_limit_errors() {
    let mut store = Store::new();
    let count = i32::try_from(MAX_ANNOTATIONS).expect("annotation count fits in i32");
    assert_eq!(store.import(&notes(MAX_ANNOTATIONS), true), count);
    let original = store.export();
    assert_eq!(store.update(&note("n0", 1)), 1);
    assert_eq!(store.undo(), 1);

    // The first element replaces an existing ID. The second would exceed the limit.
    let batch = c"<xfdf><annots><text name='n0' page='0' rect='1,2,3,4'/><text name='extra' page='0' rect='1,2,3,4'/></annots></xfdf>";
    assert!(!store.add(&note("extra", 2)));
    assert_eq!(
        unsafe { vellum_rs_store_import_xfdf(store.0, batch.as_ptr()) },
        -1
    );
    assert_eq!(
        unsafe {
            vellum_rs_store_import_xfdf_with_page_size(store.0, batch.as_ptr(), 612.0, 792.0)
        },
        -1
    );
    assert_eq!(store.import(batch, false), -1);
    assert_eq!(store.import(&notes(MAX_ANNOTATIONS + 1), true), -1);
    assert!(store.export() == original);
    assert_eq!(store.redo(), 1);
    assert!(store.export() != original);
    assert_eq!(store.undo(), 1);
    assert_eq!(store.undo(), 1);
    assert_eq!(store.export(), b"[]");
    assert_eq!(store.undo(), 0);
    assert_eq!(store.import(batch, false), 2);
}

#[test]
fn oversized_image_update_is_distinct_from_missing_id_and_preserves_redo() {
    let mut store = Store::new();
    let prefix = "data:image/jpeg;base64,";
    let encoded_len = (MAX_ANNOTATION_IMAGE_DATA_URL_LEN - prefix.len()) / 4 * 4;
    let stamp = format!(
        r#"{{"type":"stamp","label":"Proof","image_data_url":"{prefix}{}"}}"#,
        "A".repeat(encoded_len)
    );
    // Fill the aggregate budget once. Each synthetic stamp fits the per-image limit.
    let count = MAX_TOTAL_IMAGE_BYTES / MAX_ANNOTATION_IMAGE_DATA_URL_LEN;
    for i in 0..count {
        assert!(store.add(&annotation(&format!("stamp{i}"), &stamp)));
    }
    assert!(store.add(&note("target", 1)));
    assert_eq!(store.update(&note("target", 2)), 1);
    assert_eq!(store.undo(), 1);
    let signature = r#"{"type":"signature","image_data_url":"data:image/png;base64,AAAA"}"#;
    assert_eq!(store.update(&annotation("missing", signature)), 0);
    assert_eq!(store.update(&annotation("target", signature)), -1);
    assert_eq!(unsafe { vellum_rs_store_can_redo(store.0) }, 1);
    // Inspect just the last entry instead of serializing all of the image data.
    let last = || {
        unsafe { &*store.0 }
            .list()
            .last()
            .expect("target")
            .kind
            .clone()
    };
    assert!(
        matches!(last(), vellum_core::AnnotationKind::Note { contents } if contents == "note 1")
    );
    assert_eq!(store.redo(), 1);
    assert_eq!(store.update(&note("target", 3)), 1);
}

#[test]
fn invalid_input_does_not_consume_history_and_updates_respect_the_undo_cap() {
    let mut store = Store::new();
    assert!(store.add(&note("target", 0)));
    for i in 1..=MAX_UNDO_HISTORY {
        assert_eq!(store.update(&note("target", i)), 1);
    }
    assert!(!store.add(c"{}"));
    assert_eq!(store.update(c"{}"), -1);
    assert_eq!(store.update(&note("missing", 1)), 0);
    assert_eq!(store.import(c"<bad/>", true), -1);
    for _ in 0..MAX_UNDO_HISTORY {
        assert_eq!(store.undo(), 1);
    }
    assert_eq!(store.undo(), 0);
    assert!(
        String::from_utf8(store.export())
            .expect("UTF-8")
            .contains("note 0")
    );
}
