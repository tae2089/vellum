use crate::annotation::{Annotation, AnnotationKind, Point, Rect};

pub(crate) const DEFAULT_PDF_PAGE_WIDTH: f32 = 612.0;
pub(crate) const DEFAULT_PDF_PAGE_HEIGHT: f32 = 792.0;

pub(crate) fn rect_from_points(points: &[Point]) -> Option<Rect> {
    if points.is_empty() {
        return None;
    }
    let min_x = points.iter().map(|p| p.x).fold(f32::INFINITY, f32::min);
    let max_x = points.iter().map(|p| p.x).fold(f32::NEG_INFINITY, f32::max);
    let min_y = points.iter().map(|p| p.y).fold(f32::INFINITY, f32::min);
    let max_y = points.iter().map(|p| p.y).fold(f32::NEG_INFINITY, f32::max);
    Some(Rect {
        x: min_x,
        y: min_y,
        width: max_x - min_x,
        height: max_y - min_y,
    })
}

fn rect_exceeds_unit(rect: &Rect) -> bool {
    rect.x > 2.0 || rect.y > 2.0 || (rect.x + rect.width) > 2.0 || (rect.y + rect.height) > 2.0
}

fn point_exceeds_unit(pt: Point) -> bool {
    pt.x > 2.0 || pt.y > 2.0
}

fn needs_pdf_normalization(annot: &Annotation) -> bool {
    if rect_exceeds_unit(&annot.rect) {
        return true;
    }
    match &annot.kind {
        AnnotationKind::Highlight { quads }
        | AnnotationKind::Underline { quads }
        | AnnotationKind::StrikeOut { quads } => quads.iter().any(rect_exceeds_unit),
        AnnotationKind::Ink { strokes, .. } => strokes
            .iter()
            .any(|s| s.iter().copied().any(point_exceeds_unit)),
        AnnotationKind::Arrow { start, end, .. } => {
            point_exceeds_unit(*start) || point_exceeds_unit(*end)
        }
        AnnotationKind::Polygon { vertices, .. } => {
            vertices.iter().copied().any(point_exceeds_unit)
        }
        AnnotationKind::Callout { anchor, knee, .. } => {
            point_exceeds_unit(*anchor) || point_exceeds_unit(*knee)
        }
        _ => false,
    }
}

fn norm_rect(rect: Rect, pw: f32, ph: f32) -> Rect {
    let x1 = rect.x;
    let x2 = rect.x + rect.width;
    let y_bottom = rect.y;
    let y_top = rect.y + rect.height;
    let nx = (x1 / pw).clamp(0.0, 1.0);
    let ny = ((ph - y_top) / ph).clamp(0.0, 1.0);
    let nw = ((x2 - x1) / pw).clamp(0.0, 1.0 - nx);
    let nh = ((y_top - y_bottom) / ph).clamp(0.0, 1.0 - ny);
    Rect {
        x: nx,
        y: ny,
        width: nw,
        height: nh,
    }
}

fn norm_point(pt: Point, pw: f32, ph: f32) -> Point {
    Point {
        x: (pt.x / pw).clamp(0.0, 1.0),
        y: ((ph - pt.y) / ph).clamp(0.0, 1.0),
    }
}

pub(crate) fn denorm_rect(rect: Rect, pw: f32, ph: f32) -> (f32, f32, f32, f32) {
    let x1 = rect.x * pw;
    let x2 = (rect.x + rect.width) * pw;
    let y_bottom = ph - (rect.y + rect.height) * ph;
    let y_top = ph - rect.y * ph;
    (x1, y_bottom, x2, y_top)
}

pub(crate) fn denorm_point(pt: Point, pw: f32, ph: f32) -> Point {
    Point {
        x: pt.x * pw,
        y: ph - pt.y * ph,
    }
}

pub(crate) fn normalize_annotation_coords(
    annot: &mut Annotation,
    page_width: f32,
    page_height: f32,
) {
    if page_width <= 0.0 || page_height <= 0.0 || !needs_pdf_normalization(annot) {
        return;
    }
    annot.rect = norm_rect(annot.rect, page_width, page_height);
    match &mut annot.kind {
        AnnotationKind::Highlight { quads }
        | AnnotationKind::Underline { quads }
        | AnnotationKind::StrikeOut { quads } => {
            for q in quads {
                *q = norm_rect(*q, page_width, page_height);
            }
        }
        AnnotationKind::Ink { strokes, .. } => {
            for stroke in strokes {
                for pt in stroke {
                    *pt = norm_point(*pt, page_width, page_height);
                }
            }
        }
        AnnotationKind::Arrow { start, end, .. } => {
            *start = norm_point(*start, page_width, page_height);
            *end = norm_point(*end, page_width, page_height);
        }
        AnnotationKind::Polygon { vertices, .. } => {
            for pt in vertices {
                *pt = norm_point(*pt, page_width, page_height);
            }
        }
        AnnotationKind::Callout { anchor, knee, .. } => {
            *anchor = norm_point(*anchor, page_width, page_height);
            *knee = norm_point(*knee, page_width, page_height);
        }
        _ => {}
    }
}
