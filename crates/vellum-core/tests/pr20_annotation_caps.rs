use vellum_core::annotation::MAX_UNDO_HISTORY;
use vellum_core::{Annotation, AnnotationKind, AnnotationStore, Color, Rect};

#[test]
fn enforces_undo_history_cap() {
    let mut store = AnnotationStore::new();
    for i in 0..(MAX_UNDO_HISTORY + 25) {
        store.add(Annotation::new(
            0,
            Rect {
                x: 0.1,
                y: 0.1,
                width: 0.2,
                height: 0.1,
            },
            Color {
                r: 255,
                g: 255,
                b: 0,
                a: 128,
            },
            AnnotationKind::Note {
                contents: format!("n-{i}"),
            },
        ));
    }
    let mut undone = 0;
    while store.undo() {
        undone += 1;
    }
    assert_eq!(undone, MAX_UNDO_HISTORY);
}
