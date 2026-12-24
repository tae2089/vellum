pub mod annotation;
pub mod document;
pub mod history;
mod mini_regex;
pub mod office;
pub mod search;
pub mod search_index;
pub mod xfdf;
mod xfdf_import;

pub use annotation::{Annotation, AnnotationKind, AnnotationStore, Color, Point, Rect};
pub use document::{DocumentInfo, OutlineItem, PageInfo, Rotation};
pub use history::AnnotationCommand;
pub use office::{
    OfficeBlock, OfficeDocumentIr, OfficeFormat, OfficePage, parse_docx_xml, parse_hwpx_xml,
};
pub use search::{SearchQuery, TextMatchRange, search_pages};
pub use search_index::{IndexedSearchQuery, SearchIndex};
pub use xfdf::{XfdfError, export_xfdf, import_xfdf};

pub const ENGINE_VERSION: &str = env!("CARGO_PKG_VERSION");
