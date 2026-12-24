use serde::{Deserialize, Serialize};
use uuid::Uuid;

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
            kind,
        }
    }
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct AnnotationStore {
    annotations: Vec<Annotation>,
}

impl AnnotationStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn add(&mut self, annotation: Annotation) -> String {
        let id = annotation.id.clone();
        self.annotations.push(annotation);
        id
    }

    pub fn remove(&mut self, id: &str) -> bool {
        let before = self.annotations.len();
        self.annotations.retain(|a| a.id != id);
        self.annotations.len() != before
    }

    pub fn list(&self) -> &[Annotation] {
        &self.annotations
    }

    pub fn to_json(&self) -> Result<String, serde_json::Error> {
        serde_json::to_string(&self.annotations)
    }

    pub fn load_json(&mut self, json: &str) -> Result<(), serde_json::Error> {
        let parsed: Vec<Annotation> = serde_json::from_str(json)?;
        self.annotations = parsed;
        Ok(())
    }
}
