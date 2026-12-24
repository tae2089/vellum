pub mod annotation;
pub mod document;
pub mod xfdf;

pub use annotation::{Annotation, AnnotationKind, AnnotationStore, Color, Point, Rect};
pub use document::{DocumentInfo, OutlineItem, PageInfo, Rotation};
pub use xfdf::{XfdfError, export_xfdf};

pub const ENGINE_VERSION: &str = env!("CARGO_PKG_VERSION");
