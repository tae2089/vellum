use vellum_core::annotation::{MAX_ANNOTATIONS, MAX_TOTAL_IMAGE_BYTES, MAX_UNDO_HISTORY};
use vellum_core::image_url::MAX_ANNOTATION_IMAGE_DATA_URL_LEN;
use vellum_core::{Annotation, AnnotationKind, AnnotationStore, Color, Rect};

fn note(id: usize) -> Annotation {
    Annotation {
        id: id.to_string(),
        page_index: 0,
        rect: Rect {
            x: 0.1,
            y: 0.2,
            width: 0.1,
            height: 0.1,
        },
        color: Color {
            r: 1,
            g: 2,
            b: 3,
            a: 255,
        },
        author: None,
        created_at: None,
        in_reply_to: None,
        status: None,
        contents: None,
        kind: AnnotationKind::Note {
            contents: "Test".into(),
        },
    }
}

fn notes(n: usize) -> Vec<Annotation> {
    (0..n).map(note).collect()
}

fn changed(id: usize) -> Annotation {
    Annotation {
        page_index: 1,
        ..note(id)
    }
}

// Leave a real edit on each side of the history cursor.
fn branch(store: &mut AnnotationStore) {
    assert!(store.update(changed(0)));
    assert!(store.undo());
    assert!(store.can_undo() && store.can_redo());
}

fn verify_branch(store: &mut AnnotationStore) {
    assert_eq!(store.list()[0], note(0));
    assert!(store.can_undo() && store.redo());
    assert_eq!(store.list()[0], changed(0));
    assert!(store.undo());
    assert_eq!(store.list()[0], note(0));
}

#[test]
fn add_update_and_merge_check_the_final_count_without_losing_history() {
    assert_eq!(MAX_ANNOTATIONS, 5_000);
    let mut store = AnnotationStore::new();
    store
        .try_replace_all(notes(MAX_ANNOTATIONS - 2))
        .expect("seed");
    assert!(store.merge_all(vec![changed(1), note(MAX_ANNOTATIONS - 2)]));
    assert_eq!(store.list().len(), MAX_ANNOTATIONS - 1);
    assert_eq!(store.list()[1], changed(1));
    store.try_add(note(MAX_ANNOTATIONS - 1)).expect("last slot");
    assert_eq!(store.list().len(), MAX_ANNOTATIONS);
    assert_eq!(store.try_update(note(1)), Ok(true));
    assert_eq!(store.try_update(note(MAX_ANNOTATIONS)), Ok(false));
    store
        .try_merge_all(vec![changed(2)])
        .expect("replacement at capacity");
    assert_eq!(store.list()[2], changed(2));

    branch(&mut store);
    let before = store.list().to_vec();
    let excess = || vec![changed(0), note(MAX_ANNOTATIONS)];
    assert!(store.try_add(note(MAX_ANNOTATIONS)).is_err());
    assert_eq!(store.add(note(MAX_ANNOTATIONS)), "");
    assert!(store.try_merge_all(excess()).is_err());
    assert!(!store.merge_all(excess()));
    // An incoming batch is bounded even if matching IDs would coalesce.
    assert!(
        store
            .try_merge_all(vec![changed(0); MAX_ANNOTATIONS + 1])
            .is_err()
    );
    assert!(!store.replace_all(notes(MAX_ANNOTATIONS + 1)));
    assert_eq!(store.list(), before);
    verify_branch(&mut store);

    assert!(store.remove("1"));
    assert_eq!(store.list().len(), MAX_ANNOTATIONS - 1);
    assert!(store.undo());
    assert_eq!(store.list(), before);
    assert!(store.redo());
    store.try_merge_all(excess()).expect("reuse removed slot");
    assert_eq!(store.list().len(), MAX_ANNOTATIONS);
    assert_eq!(store.list()[0], changed(0));
}

fn image_bytes(store: &AnnotationStore) -> usize {
    store
        .list()
        .iter()
        .map(|item| match &item.kind {
            AnnotationKind::Stamp {
                image_data_url: Some(url),
                ..
            }
            | AnnotationKind::Signature {
                image_data_url: Some(url),
            } => url.len(),
            _ => 0,
        })
        .sum()
}

fn check_import(store: &mut AnnotationStore, count: usize, bytes: usize, accepted: bool) {
    if accepted {
        assert!(!store.can_redo());
        assert_eq!(store.list().len(), count);
        assert_eq!(image_bytes(store), bytes);
        assert!(store.undo());
        assert_eq!(store.list(), [note(0)]);
        assert!(store.redo());
        assert_eq!(store.list().len(), count);
        assert_eq!(image_bytes(store), bytes);
    } else {
        assert_eq!(store.list(), [note(0)]);
        verify_branch(store);
        assert!(store.undo());
        assert_eq!(store.list().len(), 0);
    }
}

fn seeded() -> AnnotationStore {
    let mut store = AnnotationStore::new();
    assert_eq!(store.add(note(0)), "0");
    branch(&mut store);
    store
}

// load_json accepts an array. Serde's store representation wraps that array
// and must validate it before exposing a store with an empty history.
fn check_imports(items: Vec<Annotation>, bytes: usize, accepted: bool) {
    let count = items.len();
    let mut json = serde_json::to_string(&items).expect("serialize annotations");
    {
        let mut store = seeded();
        assert_eq!(store.try_replace_all(items).is_ok(), accepted);
        check_import(&mut store, count, bytes, accepted);
    }
    {
        let mut store = seeded();
        assert_eq!(store.load_json(&json).is_ok(), accepted);
        check_import(&mut store, count, bytes, accepted);
    }
    json.insert_str(0, r#"{"annotations":"#);
    json.push('}');
    let decoded = serde_json::from_str::<AnnotationStore>(&json);
    assert_eq!(decoded.is_ok(), accepted);
    if let Ok(store) = decoded {
        assert_eq!(store.list().len(), count);
        assert_eq!(image_bytes(&store), bytes);
        assert!(!store.can_undo() && !store.can_redo());
    }
}

#[test]
fn count_boundaries_apply_to_store_replacement_and_both_json_formats() {
    for n in [MAX_ANNOTATIONS - 1, MAX_ANNOTATIONS, MAX_ANNOTATIONS + 1] {
        check_imports(notes(n), 0, n <= MAX_ANNOTATIONS);
    }
}

// Ten images leave a small final slot. Vary only that slot by one byte.
// The synthetic URL includes its prefix and optional base64 whitespace.
const CHUNK: usize = MAX_ANNOTATION_IMAGE_DATA_URL_LEN - 8;
const LAST: usize = MAX_TOTAL_IMAGE_BYTES - 10 * CHUNK;

fn image(id: usize, length: usize) -> Annotation {
    let mut url = String::with_capacity(length);
    url.push_str("data:image/png;base64,");
    let body = length - url.len();
    url.extend(std::iter::repeat_n('\n', body % 4));
    url.extend(std::iter::repeat_n('A', body - body % 4));
    let image_data_url = Some(url);
    let kind = if id.is_multiple_of(2) {
        AnnotationKind::Stamp {
            label: "Test".into(),
            image_data_url,
            rotation_deg: None,
        }
    } else {
        AnnotationKind::Signature { image_data_url }
    };
    Annotation { kind, ..note(id) }
}

fn images(tail: usize) -> Vec<Annotation> {
    let mut items = vec![note(0)];
    items.extend((1..=10).map(|id| image(id, CHUNK)));
    items.push(image(11, tail));
    items
}

fn check_image_edits() {
    let mut store = AnnotationStore::new();
    store.add(note(0));
    for id in 1..=10 {
        store.try_add(image(id, CHUNK)).expect("base image");
    }
    branch(&mut store);
    assert!(store.try_add(image(11, LAST + 1)).is_err());
    assert_eq!(store.add(image(11, LAST + 1)), "");
    assert_eq!(image_bytes(&store), MAX_TOTAL_IMAGE_BYTES - LAST);
    verify_branch(&mut store);
    store.try_add(image(11, LAST - 1)).expect("one byte left");
    assert_eq!(image_bytes(&store), MAX_TOTAL_IMAGE_BYTES - 1);
    assert!(store.undo());
    assert_ne!(store.add(image(11, LAST)), "");
    assert_eq!(image_bytes(&store), MAX_TOTAL_IMAGE_BYTES);

    assert!(store.update(image(11, LAST - 1)));
    assert_eq!(store.try_update(image(11, LAST)), Ok(true));
    branch(&mut store);
    assert!(store.try_update(image(11, LAST + 1)).is_err());
    assert!(!store.update(image(11, LAST + 1)));
    let over = || vec![changed(0), image(11, LAST + 1)];
    assert!(store.try_merge_all(over()).is_err());
    assert!(!store.merge_all(over()));
    assert_eq!(image_bytes(&store), MAX_TOTAL_IMAGE_BYTES);
    assert_eq!(store.list().len(), 12);
    verify_branch(&mut store);
    assert!(store.undo());
    assert_eq!(image_bytes(&store), MAX_TOTAL_IMAGE_BYTES - 1);
    assert!(store.redo());
    assert_eq!(image_bytes(&store), MAX_TOTAL_IMAGE_BYTES);

    assert!(store.remove("11"));
    assert_eq!(image_bytes(&store), MAX_TOTAL_IMAGE_BYTES - LAST);
    assert!(store.undo());
    assert_eq!(image_bytes(&store), MAX_TOTAL_IMAGE_BYTES);
    assert!(store.redo());
    store
        .try_add(image(12, LAST))
        .expect("reuse freed URL bytes");
    assert_eq!(image_bytes(&store), MAX_TOTAL_IMAGE_BYTES);

    // Remapping removes the commands for image 13 but retains its current
    // page-zero image. Undoing the older update would now restore too many bytes.
    assert!(store.update(note(12)));
    let mut extra = image(13, LAST);
    extra.page_index = 1;
    store.try_add(extra).expect("free image slot");
    assert!(store.update(image(13, LAST)));
    store.remap_for_delete_page(1);
    assert!(!store.can_undo() && !store.undo());
    assert_eq!(image_bytes(&store), MAX_TOTAL_IMAGE_BYTES);
    assert!(store.clear());
    assert_eq!(image_bytes(&store), 0);
    assert!(store.undo());
    assert_eq!(image_bytes(&store), MAX_TOTAL_IMAGE_BYTES);
}

fn check_image_merge() {
    let mut store = AnnotationStore::new();
    assert!(store.replace_all(images(LAST - 1)));
    store
        .try_merge_all(vec![image(11, LAST)])
        .expect("only the new URL counts");
    assert_eq!(image_bytes(&store), MAX_TOTAL_IMAGE_BYTES);
    assert!(store.undo());
    assert_eq!(image_bytes(&store), MAX_TOTAL_IMAGE_BYTES - 1);
    assert!(store.redo());
    assert_eq!(image_bytes(&store), MAX_TOTAL_IMAGE_BYTES);
}

#[test]
fn combined_stamp_and_signature_bytes_are_bounded_across_edits_and_imports() {
    assert_eq!(MAX_TOTAL_IMAGE_BYTES, 20 * 1024 * 1024);
    // Deliberately serialize these cases so large stores do not coexist.
    check_image_edits();
    check_image_merge();
    for tail in [LAST - 1, LAST, LAST + 1] {
        check_imports(images(tail), 10 * CHUNK + tail, tail <= LAST);
    }
}

fn check_history(mut store: AnnotationStore, commands: usize) {
    let final_state = store.list().to_vec();
    let retained = commands.min(MAX_UNDO_HISTORY);
    for _ in 0..retained {
        assert!(store.can_undo() && store.undo());
    }
    assert!(!store.can_undo() && !store.undo());
    assert_eq!(store.list(), notes(commands - retained));
    for _ in 0..retained {
        assert!(store.can_redo() && store.redo());
    }
    assert!(!store.can_redo() && !store.redo());
    assert_eq!(store.list(), final_state);
}

#[test]
fn every_edit_path_retains_only_the_last_two_hundred_commands() {
    assert_eq!(MAX_UNDO_HISTORY, 200);
    for total in [MAX_UNDO_HISTORY - 1, MAX_UNDO_HISTORY, MAX_UNDO_HISTORY + 1] {
        let mut base = AnnotationStore::new();
        for i in 0..total - 1 {
            let mut item = note(i);
            if i == 1 {
                item.in_reply_to = Some("0".into());
            }
            base.try_add(item).expect("setup");
        }
        let mut store = base.clone();
        assert_ne!(store.add(note(total)), "");
        check_history(store, total);

        let mut store = base.clone();
        assert!(store.update(changed(2)));
        check_history(store, total);

        let mut store = base.clone();
        assert!(store.remove("2"));
        check_history(store, total);

        let mut store = base.clone();
        assert!(store.remove("0"));
        assert_eq!(store.list().len(), total - 3);
        check_history(store, total);

        let mut store = base.clone();
        assert!(store.merge_all(vec![changed(2), note(total)]));
        check_history(store, total);

        let mut store = base.clone();
        assert!(store.replace_all(vec![note(total)]));
        check_history(store, total);

        let mut store = base.clone();
        assert!(store.clear());
        assert!(!store.clear());
        check_history(store, total);

        base.load_json("[]").expect("clear via JSON");
        check_history(base, total);
    }
}

#[test]
fn page_remapping_cannot_restore_an_extra_item_into_a_full_store() {
    for batch in [false, true] {
        let mut items = notes(MAX_ANNOTATIONS);
        if batch {
            items[1].in_reply_to = Some("0".into());
        }
        let mut store = AnnotationStore::new();
        assert!(store.replace_all(items));
        assert!(store.remove("0"));
        store.try_add(changed(MAX_ANNOTATIONS)).expect("free slot");
        assert!(store.update(note(MAX_ANNOTATIONS)));
        // The replacement is on page zero but its original add and update commands
        // touch page one. Deleting that page leaves the older remove on top.
        store.remap_for_delete_page(1);
        assert!(!store.can_undo() && !store.undo());
        assert_eq!(store.list().len(), MAX_ANNOTATIONS - usize::from(batch));
        assert_eq!(store.list()[0], note(1 + usize::from(batch)));
    }

    let mut store = AnnotationStore::new();
    assert!(store.replace_all(notes(MAX_ANNOTATIONS)));
    assert!(store.update(changed(0)));
    assert!(store.remove("0"));
    store.try_add(note(MAX_ANNOTATIONS)).expect("free slot");
    assert!(store.undo() && store.undo() && store.undo());
    store.remap_for_delete_page(1);
    assert!(!store.can_redo() && !store.redo());
    assert_eq!(store.list(), notes(MAX_ANNOTATIONS));
}
