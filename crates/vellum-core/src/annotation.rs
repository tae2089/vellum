use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::history::{
    AnnotationCommand, collect_cascade_remove_indices, remap_vec_delete, remap_vec_move,
};
use crate::image_url::sanitize_annotation_image;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Point {
    pub x: f32,
    pub y: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Color {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Color {
    pub fn to_hex_rgb(self) -> String {
        format!("#{:02X}{:02X}{:02X}", self.r, self.g, self.b)
    }

    pub fn opacity(self) -> f32 {
        f32::from(self.a) / 255.0
    }

    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    pub fn from_hex_and_opacity(hex: &str, opacity: f32) -> Option<Self> {
        let stripped = hex.trim().strip_prefix('#').unwrap_or(hex.trim());
        if stripped.len() != 6 || !stripped.is_ascii() {
            return None;
        }
        let r = u8::from_str_radix(&stripped[0..2], 16).ok()?;
        let g = u8::from_str_radix(&stripped[2..4], 16).ok()?;
        let b = u8::from_str_radix(&stripped[4..6], 16).ok()?;
        let a = (opacity.clamp(0.0, 1.0) * 255.0).round().clamp(0.0, 255.0) as u8;
        Some(Self { r, g, b, a })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AnnotationStatus {
    Accepted,
    Rejected,
    Cancelled,
    Completed,
    None,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum AnnotationKind {
    Highlight {
        quads: Vec<Rect>,
    },
    Underline {
        quads: Vec<Rect>,
    },
    StrikeOut {
        quads: Vec<Rect>,
    },
    Ink {
        strokes: Vec<Vec<Point>>,
        stroke_width: f32,
    },
    Rectangle {
        stroke_width: f32,
        fill: Option<Color>,
    },
    FreeText {
        text: String,
        font_size: f32,
    },
    Note {
        contents: String,
    },
    Redact {
        overlay_text: Option<String>,
        applied: bool,
    },
    Signature {
        image_data_url: Option<String>,
    },
    Stamp {
        label: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        image_data_url: Option<String>,
    },
    Watermark {
        text: String,
        opacity: f32,
        rotation_deg: f32,
    },
    Arrow {
        start: Point,
        end: Point,
        stroke_width: f32,
    },
    Cloud {
        stroke_width: f32,
    },
    Polygon {
        vertices: Vec<Point>,
        stroke_width: f32,
    },
    Callout {
        text: String,
        anchor: Point,
        knee: Point,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Annotation {
    pub id: String,
    pub page_index: u32,
    pub rect: Rect,
    pub color: Color,
    pub author: Option<String>,
    pub created_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub in_reply_to: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<AnnotationStatus>,
    pub kind: AnnotationKind,
}

impl Annotation {
    pub fn new(page_index: u32, rect: Rect, color: Color, kind: AnnotationKind) -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            page_index,
            rect,
            color,
            author: None,
            created_at: None,
            in_reply_to: None,
            status: None,
            kind,
        }
    }
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct AnnotationStore {
    annotations: Vec<Annotation>,
    #[serde(skip)]
    undo_stack: Vec<AnnotationCommand>,
    #[serde(skip)]
    redo_stack: Vec<AnnotationCommand>,
}

impl AnnotationStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn add(&mut self, mut annotation: Annotation) -> String {
        if annotation.id.is_empty() {
            annotation.id = Uuid::new_v4().to_string();
        }
        sanitize_annotation_image(&mut annotation);
        let id = annotation.id.clone();
        let command = AnnotationCommand::Add { annotation };
        command.apply(&mut self.annotations);
        self.undo_stack.push(command);
        self.redo_stack.clear();
        id
    }

    pub fn remove(&mut self, id: &str) -> bool {
        if !self.annotations.iter().any(|a| a.id == id) {
            return false;
        }
        // Cascade-delete transitive reply annotations so orphaned replies never leak into saves (#563).
        let indices = collect_cascade_remove_indices(&self.annotations, id);
        let mut items: Vec<(usize, Annotation)> = Vec::with_capacity(indices.len());
        for idx in indices.into_iter().rev() {
            items.push((idx, self.annotations.remove(idx)));
        }
        items.reverse();
        let command = if items.len() == 1 {
            let Some((index, annotation)) = items.pop() else {
                return false;
            };
            AnnotationCommand::Remove { index, annotation }
        } else {
            AnnotationCommand::RemoveBatch { items }
        };
        self.undo_stack.push(command);
        self.redo_stack.clear();
        true
    }

    pub fn update(&mut self, mut annotation: Annotation) -> bool {
        let Some(index) = self.annotations.iter().position(|a| a.id == annotation.id) else {
            return false;
        };
        sanitize_annotation_image(&mut annotation);
        let previous = std::mem::replace(&mut self.annotations[index], annotation.clone());
        self.undo_stack.push(AnnotationCommand::Update {
            index,
            previous,
            next: annotation,
        });
        self.redo_stack.clear();
        true
    }

    pub fn replace_all(&mut self, mut next: Vec<Annotation>) {
        for annotation in &mut next {
            sanitize_annotation_image(annotation);
        }
        let previous = std::mem::replace(&mut self.annotations, next.clone());
        self.undo_stack
            .push(AnnotationCommand::ReplaceAll { previous, next });
        self.redo_stack.clear();
    }

    pub fn clear(&mut self) -> bool {
        if self.annotations.is_empty() {
            return false;
        }
        self.replace_all(Vec::new());
        true
    }

    pub fn remap_for_delete_page(&mut self, deleted_page_index: u32) {
        remap_vec_delete(&mut self.annotations, deleted_page_index);
        self.undo_stack
            .retain_mut(|cmd| cmd.remap_page_delete(deleted_page_index));
        self.redo_stack
            .retain_mut(|cmd| cmd.remap_page_delete(deleted_page_index));
    }

    pub fn remap_for_move_page(&mut self, from_index: u32, to_index: u32) {
        if from_index == to_index {
            return;
        }
        remap_vec_move(&mut self.annotations, from_index, to_index);
        for cmd in &mut self.undo_stack {
            cmd.remap_page_move(from_index, to_index);
        }
        for cmd in &mut self.redo_stack {
            cmd.remap_page_move(from_index, to_index);
        }
    }

    pub fn undo(&mut self) -> bool {
        let Some(command) = self.undo_stack.pop() else {
            return false;
        };
        command.revert(&mut self.annotations);
        self.redo_stack.push(command);
        true
    }

    pub fn redo(&mut self) -> bool {
        let Some(command) = self.redo_stack.pop() else {
            return false;
        };
        command.apply(&mut self.annotations);
        self.undo_stack.push(command);
        true
    }

    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo_stack.is_empty()
    }

    pub fn list(&self) -> &[Annotation] {
        &self.annotations
    }

    pub fn to_json(&self) -> Result<String, serde_json::Error> {
        serde_json::to_string(&self.annotations)
    }

    pub fn load_json(&mut self, json: &str) -> Result<(), serde_json::Error> {
        let parsed: Vec<Annotation> = serde_json::from_str(json)?;
        self.replace_all(parsed);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_note(id: &str, text: &str) -> Annotation {
        Annotation {
            id: id.to_string(),
            page_index: 0,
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
            kind: AnnotationKind::Note {
                contents: text.to_string(),
            },
        }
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
        assert!(!store.can_undo());
        assert!(!store.can_redo());

        store.add(sample_note("a1", "first"));
        store.add(sample_note("a2", "second"));
        assert_eq!(store.list().len(), 2);
        assert!(store.can_undo());

        let mut updated = sample_note("a1", "updated");
        updated.page_index = 1;
        assert!(store.update(updated.clone()));
        assert!(!store.update(sample_note("missing", "nope")));
        assert_eq!(store.list()[0], updated);

        assert!(store.remove("a2"));
        assert!(!store.remove("missing"));
        assert_eq!(store.list().len(), 1);

        assert!(store.undo());
        assert_eq!(store.list().len(), 2);
        assert_eq!(store.list()[1].id, "a2");

        assert!(store.undo());
        assert_eq!(store.list()[0].page_index, 0);
        assert!(store.can_redo());

        assert!(store.redo());
        assert_eq!(store.list()[0].page_index, 1);

        // New mutation clears redo stack.
        assert!(store.clear());
        assert_eq!(store.list(), []);
        assert!(!store.clear());
        assert!(!store.can_redo());

        assert!(store.undo());
        assert_eq!(store.list().len(), 2);
    }
}
