use vellum_core::{Annotation, AnnotationKind, AnnotationStore, Color, Rect};

fn note_on_page(id: &str, page_index: u32, text: &str) -> Annotation {
    Annotation {
        id: id.to_string(),
        page_index,
        rect: Rect {
            x: 0.1,
            y: 0.2,
            width: 0.3,
            height: 0.1,
        },
        color: Color {
            r: 255,
            g: 235,
            b: 59,
            a: 128,
        },
        author: Some("tester".to_string()),
        created_at: None,
        in_reply_to: None,
        status: None,
        contents: None,
        kind: AnnotationKind::Note {
            contents: text.to_string(),
        },
    }
}

#[test]
fn remap_page_delete_and_move_preserve_history_without_extra_undo() {
    let mut store = AnnotationStore::new();
    store.add(note_on_page("a1", 1, "page 2"));
    store.add(note_on_page("a2", 2, "page 3"));

    store.remap_for_delete_page(0);
    assert_eq!(store.list()[0].page_index, 0);
    assert_eq!(store.list()[1].page_index, 1);

    // Exactly two undo steps remain (no synthetic remap entry).
    assert!(store.undo());
    assert_eq!(store.list().len(), 1);
    assert_eq!(store.list()[0].page_index, 0);
    assert!(store.redo());
    assert_eq!(store.list().len(), 2);
    assert_eq!(store.list()[1].page_index, 1);

    store.remap_for_move_page(1, 0);
    assert_eq!(store.list()[0].page_index, 1);
    assert_eq!(store.list()[1].page_index, 0);

    assert!(store.undo());
    assert_eq!(store.list().len(), 1);
    assert_eq!(store.list()[0].id, "a1");
    assert_eq!(store.list()[0].page_index, 1);
    assert!(store.redo());
    assert_eq!(store.list().len(), 2);
    assert_eq!(store.list()[1].page_index, 0);
}
