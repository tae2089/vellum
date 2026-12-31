mod append;
mod limits;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::history::{
    AnnotationCommand, collect_cascade_remove_indices, merge_annotations, remap_vec_delete,
    remap_vec_move, remap_vec_rotate,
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
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rotation_deg: Option<f32>,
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
        #[serde(default, skip_serializing_if = "Option::is_none")]
        head: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tail: Option<String>,
    },
    Cloud {
        stroke_width: f32,
    },
    Polygon {
        vertices: Vec<Point>,
        stroke_width: f32,
        #[serde(default = "default_true")]
        closed: bool,
    },
    Callout {
        text: String,
        anchor: Point,
        knee: Point,
    },
}

fn default_true() -> bool {
    true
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
    /// Review note attached to a shape (`/Contents`, XFDF `<contents>`), #2466.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contents: Option<String>,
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
            contents: None,
            kind,
        }
    }
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct AnnotationStore {
    #[serde(deserialize_with = "limits::deserialize_annotations")]
    annotations: Vec<Annotation>,
    #[serde(skip)]
    undo_stack: Vec<AnnotationCommand>,
    #[serde(skip)]
    redo_stack: Vec<AnnotationCommand>,
}

pub const MAX_ANNOTATIONS: usize = 5_000;
pub const MAX_UNDO_HISTORY: usize = 200;
pub const MAX_TOTAL_IMAGE_BYTES: usize = 20 * 1024 * 1024;

impl AnnotationStore {
    pub fn new() -> Self {
        Self::default()
    }

    fn push_undo(&mut self, command: AnnotationCommand) {
        self.undo_stack.push(command);
        if self.undo_stack.len() > MAX_UNDO_HISTORY {
            let excess = self.undo_stack.len() - MAX_UNDO_HISTORY;
            self.undo_stack.drain(0..excess);
        }
        self.redo_stack.clear();
    }

    pub fn try_add(&mut self, mut annotation: Annotation) -> Result<String, &'static str> {
        sanitize_annotation_image(&mut annotation);
        limits::check(self.annotations.iter().chain([&annotation]))?;
        if annotation.id.is_empty() {
            annotation.id = Uuid::new_v4().to_string();
        }
        let id = annotation.id.clone();
        let command = AnnotationCommand::Add { annotation };
        command.apply(&mut self.annotations);
        self.push_undo(command);
        Ok(id)
    }

    /// Returns an empty ID if the store limit is reached. Use `try_add` for diagnostics.
    pub fn add(&mut self, annotation: Annotation) -> String {
        self.try_add(annotation).unwrap_or_default()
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
        self.push_undo(command);
        true
    }

    pub fn try_update(&mut self, mut annotation: Annotation) -> Result<bool, &'static str> {
        let Some(index) = self.annotations.iter().position(|a| a.id == annotation.id) else {
            return Ok(false);
        };
        sanitize_annotation_image(&mut annotation);
        limits::check_update(&self.annotations, index, &annotation)?;
        let previous = std::mem::replace(&mut self.annotations[index], annotation.clone());
        self.push_undo(AnnotationCommand::Update {
            index,
            previous,
            next: annotation,
        });
        Ok(true)
    }

    pub fn update(&mut self, annotation: Annotation) -> bool {
        self.try_update(annotation).unwrap_or(false)
    }

    fn commit_replacement(&mut self, next: Vec<Annotation>) {
        let previous = std::mem::replace(&mut self.annotations, next.clone());
        self.push_undo(AnnotationCommand::ReplaceAll { previous, next });
    }

    pub fn try_replace_all(&mut self, mut next: Vec<Annotation>) -> Result<(), &'static str> {
        limits::prepare(&mut next)?;
        self.commit_replacement(next);
        Ok(())
    }

    pub fn replace_all(&mut self, next: Vec<Annotation>) -> bool {
        self.try_replace_all(next).is_ok()
    }

    pub fn try_merge_all(&mut self, mut incoming: Vec<Annotation>) -> Result<(), &'static str> {
        // Bound the incoming batch as well as the final state. Replacements
        // with matching IDs consume the new image size instead of both sizes.
        limits::prepare(&mut incoming)?;
        let next = merge_annotations(&self.annotations, incoming);
        limits::check(&next)?;
        self.commit_replacement(next);
        Ok(())
    }

    pub fn merge_all(&mut self, incoming: Vec<Annotation>) -> bool {
        self.try_merge_all(incoming).is_ok()
    }

    pub fn clear(&mut self) -> bool {
        if self.annotations.is_empty() {
            return false;
        }
        self.replace_all(Vec::new())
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

    pub fn remap_for_rotate_page(&mut self, page_index: u32, delta_degrees: u16) {
        if delta_degrees.is_multiple_of(360) {
            return;
        }
        remap_vec_rotate(&mut self.annotations, page_index, delta_degrees);
        for cmd in &mut self.undo_stack {
            cmd.remap_page_rotate(page_index, delta_degrees);
        }
        for cmd in &mut self.redo_stack {
            cmd.remap_page_rotate(page_index, delta_degrees);
        }
    }

    pub fn undo(&mut self) -> bool {
        if !self.can_undo() {
            return false;
        }
        let Some(command) = self.undo_stack.pop() else {
            return false;
        };
        command.revert(&mut self.annotations);
        self.redo_stack.push(command);
        true
    }

    pub fn redo(&mut self) -> bool {
        if !self.can_redo() {
            return false;
        }
        let Some(command) = self.redo_stack.pop() else {
            return false;
        };
        command.apply(&mut self.annotations);
        self.undo_stack.push(command);
        true
    }

    pub fn can_undo(&self) -> bool {
        self.undo_stack
            .last()
            .is_some_and(|cmd| limits::can_replay(&self.annotations, cmd, true))
    }

    pub fn can_redo(&self) -> bool {
        self.redo_stack
            .last()
            .is_some_and(|cmd| limits::can_replay(&self.annotations, cmd, false))
    }

    pub fn list(&self) -> &[Annotation] {
        &self.annotations
    }

    pub fn to_json(&self) -> Result<String, serde_json::Error> {
        serde_json::to_string(&self.annotations)
    }

    pub fn load_json(&mut self, json: &str) -> Result<(), serde_json::Error> {
        let parsed: Vec<Annotation> = serde_json::from_str(json)?;
        self.try_replace_all(parsed)
            .map_err(serde::de::Error::custom)
    }
}
