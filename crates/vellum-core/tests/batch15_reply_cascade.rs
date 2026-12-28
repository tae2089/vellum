use vellum_core::annotation::{Annotation, AnnotationKind, AnnotationStore, Color, Rect};
use vellum_core::xfdf::export_xfdf;

fn make_note(id: &str, contents: &str, in_reply_to: Option<&str>) -> Annotation {
    Annotation {
        id: id.to_string(),
        page_index: 0,
        rect: Rect {
            x: 0.1,
            y: 0.1,
            width: 0.2,
            height: 0.05,
        },
        color: Color {
            r: 255,
            g: 220,
            b: 0,
            a: 255,
        },
        author: Some("alice".to_string()),
        created_at: None,
        in_reply_to: in_reply_to.map(str::to_string),
        status: None,
        contents: None,
        kind: AnnotationKind::Note {
            contents: contents.to_string(),
        },
    }
}

#[test]
fn cascade_deletes_nested_replies_and_restores_all_in_single_undo_563() {
    let mut store = AnnotationStore::new();
    store.add(make_note("parent", "Parent note", None));
    store.add(make_note("sibling", "Unrelated note", None));
    store.add(make_note("reply-1", "First reply", Some("parent")));
    store.add(make_note("reply-2", "Nested reply", Some("reply-1")));

    assert!(store.remove("parent"));
    let remaining: Vec<&str> = store.list().iter().map(|a| a.id.as_str()).collect();
    assert_eq!(remaining, vec!["sibling"]);

    let xfdf = export_xfdf(store.list());
    assert!(!xfdf.contains("First reply"));
    assert!(!xfdf.contains("Nested reply"));
    assert!(xfdf.contains("Unrelated note"));

    // One undo restores parent + both replies
    assert!(store.undo());
    let restored: Vec<&str> = store.list().iter().map(|a| a.id.as_str()).collect();
    assert_eq!(restored, vec!["parent", "sibling", "reply-1", "reply-2"]);

    // One redo removes parent + both replies again
    assert!(store.redo());
    let after_redo: Vec<&str> = store.list().iter().map(|a| a.id.as_str()).collect();
    assert_eq!(after_redo, vec!["sibling"]);
}
