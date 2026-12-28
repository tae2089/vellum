use std::collections::HashMap;

use serde::Deserialize;
use vellum_core::{
    Annotation, AnnotationKind, AnnotationStore, Color, Rect, import_xfdf_with_page_sizes,
};

const FIXTURE: &str = include_str!("../../../tests/fixtures/annotation-history.json");
const PAGES: [(f32, f32); 3] = [(612.0, 792.0); 3];
type Check = Result<(), &'static str>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    scenario: String,
    epsilon: f32,
    page_count: usize,
    records: HashMap<String, Record>,
    steps: Vec<Step>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    id: String,
    page_index: u32,
    rect: [f32; 4],
    in_reply_to: Option<String>,
    text: String,
}

impl Record {
    fn note(&self) -> Annotation {
        let [x, y, width, height] = self.rect;
        Annotation {
            id: self.id.clone(),
            page_index: self.page_index,
            rect: Rect {
                x,
                y,
                width,
                height,
            },
            color: Color {
                r: 255,
                g: 235,
                b: 59,
                a: 255,
            },
            author: None,
            created_at: None,
            in_reply_to: self.in_reply_to.clone(),
            status: None,
            contents: None,
            kind: AnnotationKind::Note {
                contents: self.text.clone(),
            },
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Step {
    #[serde(flatten)]
    action: Action,
    expected: Vec<String>,
    can_undo: bool,
    can_redo: bool,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum Action {
    Add { record: String },
    Update { record: String },
    Merge { xfdf: String },
    Move { from: u32, to: u32 },
    Rotate { page_index: u32, degrees: u16 },
    Undo,
    Redo,
    Remove { id: String },
}

fn require(condition: bool, field: &'static str) -> Check {
    if condition { Ok(()) } else { Err(field) }
}

fn apply(scenario: &Fixture, store: &mut AnnotationStore, action: &Action) -> Check {
    let lookup = |key: &str| scenario.records.get(key).ok_or("record");
    match action {
        Action::Add { record } => {
            let source = lookup(record)?;
            let id = store.try_add(source.note()).map_err(|_| "add")?;
            require(id == source.id, "id")?;
        }
        Action::Update { record } => {
            let updated = store
                .try_update(lookup(record)?.note())
                .map_err(|_| "update")?;
            require(updated, "update")?;
        }
        Action::Merge { xfdf } => {
            let report = import_xfdf_with_page_sizes(xfdf, &PAGES).map_err(|_| "xfdf")?;
            require(
                !report.annotations.is_empty() && report.skipped.is_empty(),
                "xfdf",
            )?;
            store
                .try_merge_all(report.annotations)
                .map_err(|_| "merge")?;
        }
        Action::Move { from, to } => store.remap_for_move_page(*from, *to),
        Action::Rotate {
            page_index,
            degrees,
        } => store.remap_for_rotate_page(*page_index, *degrees),
        Action::Undo => require(store.undo(), "undo")?,
        Action::Redo => require(store.redo(), "redo")?,
        Action::Remove { id } => require(store.remove(id), "remove")?,
    }
    Ok(())
}

fn compare_note(actual: &Annotation, expected: &Record, epsilon: f32) -> Check {
    require(actual.id == expected.id, "id")?;
    require(actual.page_index == expected.page_index, "pageIndex")?;
    require(actual.in_reply_to == expected.in_reply_to, "inReplyTo")?;
    let Rect {
        x,
        y,
        width,
        height,
    } = actual.rect;
    let names = ["rect.x", "rect.y", "rect.width", "rect.height"];
    for ((value, reference), field) in [x, y, width, height]
        .into_iter()
        .zip(expected.rect)
        .zip(names)
    {
        require((value - reference).abs() <= epsilon, field)?;
    }
    let AnnotationKind::Note { contents } = &actual.kind else {
        return Err("kind");
    };
    require(contents == &expected.text, "text")
}

fn compare_step(scenario: &Fixture, store: &AnnotationStore, step: &Step) -> Check {
    require(store.list().len() == step.expected.len(), "count")?;
    for (actual, key) in store.list().iter().zip(&step.expected) {
        let expected = scenario.records.get(key).ok_or("expected")?;
        compare_note(actual, expected, scenario.epsilon)?;
    }
    require(store.can_undo() == step.can_undo, "canUndo")?;
    require(store.can_redo() == step.can_redo, "canRedo")
}

// Limit diagnostics to a public scenario label, 1-based step and a fixed
// field name. Never propagate an import error, record value or annotation.
fn report(scenario: &str, step: usize, result: Check) -> Result<(), String> {
    result.map_err(|field| format!("{scenario} step {step} {field}"))
}

#[test]
fn shared_history_matches_after_each_command() {
    let Ok(scenario) = serde_json::from_str::<Fixture>(FIXTURE) else {
        panic!("annotation-history step 0 fixture");
    };
    let name = &scenario.scenario;
    assert!(
        scenario.page_count == PAGES.len(),
        "{name} step 0 pageCount"
    );
    assert!(
        scenario.epsilon.is_finite() && scenario.epsilon >= 0.0,
        "{name} step 0 epsilon"
    );
    assert!(!scenario.steps.is_empty(), "{name} step 0 steps");
    let mut store = AnnotationStore::new();
    for (index, step) in scenario.steps.iter().enumerate() {
        let check = apply(&scenario, &mut store, &step.action)
            .and_then(|()| compare_step(&scenario, &store, step));
        if let Err(message) = report(name, index + 1, check) {
            panic!("{message}");
        }
    }
}

#[test]
fn comparison_is_tolerant_only_for_geometry_and_reports_no_values() {
    const EPSILON: f32 = 1.0 / 1024.0;
    let expected = Record {
        id: "sample-id".into(),
        page_index: 1,
        rect: [0.125, 0.25, 0.5, 0.125],
        in_reply_to: Some("sample-parent".into()),
        text: "Sample text".into(),
    };
    let check =
        |actual: &Annotation| report("comparison", 2, compare_note(actual, &expected, EPSILON));
    let mismatch = |field: &str, change: fn(&mut Annotation)| {
        let mut actual = expected.note();
        change(&mut actual);
        assert!(
            check(&actual) == Err(format!("comparison step 2 {field}")),
            "comparison step 2 {field}"
        );
    };
    let mut actual = expected.note();
    actual.rect.x += EPSILON;
    actual.rect.y -= EPSILON;
    assert!(check(&actual).is_ok(), "comparison step 2 epsilon");

    mismatch("rect.width", |a| a.rect.width += 2.0 * EPSILON);
    mismatch("rect.height", |a| a.rect.height = f32::NAN);
    mismatch("text", |a| {
        a.kind = AnnotationKind::Note {
            contents: "Other text".into(),
        };
    });
    mismatch("kind", |a| {
        a.kind = AnnotationKind::Cloud { stroke_width: 1.0 }
    });
    mismatch("inReplyTo", |a| a.in_reply_to = None);
    mismatch("pageIndex", |a| a.page_index = 2);
    mismatch("id", |a| a.id = "other-id".into());
}
