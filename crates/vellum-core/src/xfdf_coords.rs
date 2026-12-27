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

pub(crate) fn normalize_stroke_width(w: &mut f32, page_width: f32, is_pdf_coords: bool) {
    let is_point_width = if is_pdf_coords { *w > 0.0 } else { *w >= 1.0 };
    if w.is_finite() && is_point_width && page_width > 0.0 {
        *w = (*w / page_width).clamp(0.0, 1.0);
    }
}

pub(crate) fn width_to_pdf_pt(w: f32, page_width: f32) -> f32 {
    if w > 0.0 && w < 1.0 && page_width > 0.0 {
        w * page_width
    } else {
        w
    }
}

/// PDF page geometry for mapping between normalized display `[0..1]` space and PDF user space (#1029).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PdfPageGeometry {
    pub crop_box: [f32; 4],
    pub rotation: u16,
}

impl PdfPageGeometry {
    pub fn from_size(width: f32, height: f32) -> Self {
        Self {
            crop_box: [0.0, 0.0, width, height],
            rotation: 0,
        }
    }
}

fn norm_point_geom(pt: Point, geom: PdfPageGeometry) -> Point {
    let [cx0, cy0, cx1, cy1] = geom.crop_box;
    let cw = (cx1 - cx0).max(1e-3);
    let ch = (cy1 - cy0).max(1e-3);
    let (dx, dy) = match geom.rotation % 360 {
        90 => ((pt.y - cy0) / ch, (pt.x - cx0) / cw),
        180 => ((cx1 - pt.x) / cw, (pt.y - cy0) / ch),
        270 => ((cy1 - pt.y) / ch, (cx1 - pt.x) / cw),
        _ => ((pt.x - cx0) / cw, (cy1 - pt.y) / ch),
    };
    Point {
        x: dx.clamp(0.0, 1.0),
        y: dy.clamp(0.0, 1.0),
    }
}

pub(crate) fn denorm_point_geom(pt: Point, geom: PdfPageGeometry) -> Point {
    let [cx0, cy0, cx1, cy1] = geom.crop_box;
    let cw = cx1 - cx0;
    let ch = cy1 - cy0;
    let (px, py) = match geom.rotation % 360 {
        90 => (cx0 + pt.y * cw, cy0 + pt.x * ch),
        180 => (cx1 - pt.x * cw, cy0 + pt.y * ch),
        270 => (cx1 - pt.y * cw, cy1 - pt.x * ch),
        _ => (cx0 + pt.x * cw, cy1 - pt.y * ch),
    };
    Point { x: px, y: py }
}

pub(crate) fn denorm_rect_geom(rect: Rect, geom: PdfPageGeometry) -> (f32, f32, f32, f32) {
    let p1 = denorm_point_geom(
        Point {
            x: rect.x,
            y: rect.y,
        },
        geom,
    );
    let p2 = denorm_point_geom(
        Point {
            x: rect.x + rect.width,
            y: rect.y + rect.height,
        },
        geom,
    );
    (
        p1.x.min(p2.x),
        p1.y.min(p2.y),
        p1.x.max(p2.x),
        p1.y.max(p2.y),
    )
}

fn norm_rect_geom(rect: Rect, geom: PdfPageGeometry) -> Rect {
    let p1 = norm_point_geom(
        Point {
            x: rect.x,
            y: rect.y,
        },
        geom,
    );
    let p2 = norm_point_geom(
        Point {
            x: rect.x + rect.width,
            y: rect.y + rect.height,
        },
        geom,
    );
    let (x1, x2) = (p1.x.min(p2.x), p1.x.max(p2.x));
    let (y1, y2) = (p1.y.min(p2.y), p1.y.max(p2.y));
    Rect {
        x: x1,
        y: y1,
        width: x2 - x1,
        height: y2 - y1,
    }
}

fn normalize_kind_stroke_widths(kind: &mut AnnotationKind, page_width: f32, is_pdf_coords: bool) {
    match kind {
        AnnotationKind::Rectangle { stroke_width, .. }
        | AnnotationKind::Cloud { stroke_width }
        | AnnotationKind::Ink { stroke_width, .. }
        | AnnotationKind::Arrow { stroke_width, .. }
        | AnnotationKind::Polygon { stroke_width, .. } => {
            normalize_stroke_width(stroke_width, page_width, is_pdf_coords);
        }
        _ => {}
    }
}

pub(crate) fn normalize_annotation_coords(
    annot: &mut Annotation,
    page_width: f32,
    page_height: f32,
) {
    normalize_annotation_coords_geom(annot, PdfPageGeometry::from_size(page_width, page_height));
}

pub(crate) fn normalize_annotation_coords_geom(annot: &mut Annotation, geom: PdfPageGeometry) {
    let [cx0, cy0, cx1, cy1] = geom.crop_box;
    let pw = cx1 - cx0;
    let ph = cy1 - cy0;
    if !pw.is_finite() || !ph.is_finite() || pw <= 0.0 || ph <= 0.0 {
        return;
    }
    let visual_w = if matches!(geom.rotation % 360, 90 | 270) {
        ph
    } else {
        pw
    };
    let is_pdf_coords = needs_pdf_normalization(annot);
    normalize_kind_stroke_widths(&mut annot.kind, visual_w, is_pdf_coords);
    if !is_pdf_coords {
        return;
    }
    annot.rect = norm_rect_geom(annot.rect, geom);
    match &mut annot.kind {
        AnnotationKind::Highlight { quads }
        | AnnotationKind::Underline { quads }
        | AnnotationKind::StrikeOut { quads } => {
            for q in quads {
                *q = norm_rect_geom(*q, geom);
            }
        }
        AnnotationKind::Ink { strokes, .. } => {
            for stroke in strokes {
                for pt in stroke {
                    *pt = norm_point_geom(*pt, geom);
                }
            }
        }
        AnnotationKind::Arrow { start, end, .. } => {
            *start = norm_point_geom(*start, geom);
            *end = norm_point_geom(*end, geom);
        }
        AnnotationKind::Polygon { vertices, .. } => {
            for pt in vertices {
                *pt = norm_point_geom(*pt, geom);
            }
        }
        AnnotationKind::Callout { anchor, knee, .. } => {
            *anchor = norm_point_geom(*anchor, geom);
            *knee = norm_point_geom(*knee, geom);
        }
        _ => {}
    }
}
