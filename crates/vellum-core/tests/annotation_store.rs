use vellum_core::annotation::{Annotation, AnnotationKind, AnnotationStore, Color, Rect};

fn sample_note(id: &str, text: &str) -> Annotation {
    let mut a = Annotation::new(
        0,
        Rect {
            x: 0.1,
            y: 0.2,
            width: 0.3,
            height: 0.1,
        },
        Color {
            r: 255,
            g: 235,
            b: 59,
            a: 128,
        },
        AnnotationKind::Note {
            contents: text.to_string(),
        },
    );
    a.id = id.to_string();
    a.author = Some("tester".to_string());
    a
}

#[test]
fn color_hex_and_opacity_roundtrip() {
    let color = Color::from_hex_and_opacity("#1a2b3c", 0.5).expect("valid color");
    assert_eq!(color.to_hex_rgb(), "#1A2B3C");
    assert_eq!(color.a, 128);
    assert!(Color::from_hex_and_opacity("12345", 1.0).is_none());
    assert!(Color::from_hex_and_opacity("#ZZZZZZ", 1.0).is_none());
}

#[test]
fn empty_id_generates_uuid() {
    let mut store = AnnotationStore::new();
    let id = store.add(sample_note("", "자동 ID"));
    assert_ne!(id, "");
    assert_eq!(store.list()[0].id, id);
}

#[test]
fn undo_redo_transitions_and_branch_clear() {
    let mut store = AnnotationStore::new();
    assert!(!store.can_undo() && !store.can_redo());
    store.add(sample_note("a1", "first"));
    store.add(sample_note("a2", "second"));
    assert_eq!(store.list().len(), 2);
    assert!(store.can_undo());
    let mut updated = sample_note("a1", "updated");
    updated.page_index = 1;
    assert!(store.update(updated.clone()) && !store.update(sample_note("missing", "nope")));
    assert_eq!(store.list()[0], updated);
    assert!(store.remove("a2") && !store.remove("missing"));
    assert_eq!(store.list().len(), 1);
    assert!(store.undo());
    assert_eq!(store.list().len(), 2);
    assert_eq!(store.list()[1].id, "a2");
    assert!(store.undo());
    assert_eq!(store.list()[0].page_index, 0);
    assert!(store.can_redo() && store.redo());
    assert_eq!(store.list()[0].page_index, 1);
    assert!(store.clear() && store.list().is_empty() && !store.clear() && !store.can_redo());
    assert!(store.undo());
    assert_eq!(store.list().len(), 2);
}
