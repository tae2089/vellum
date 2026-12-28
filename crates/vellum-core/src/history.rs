use std::cmp::Ordering;

use crate::annotation::{Annotation, AnnotationKind, Point, Rect};

fn remap_index_delete(page_index: u32, deleted: u32) -> Option<u32> {
    match page_index.cmp(&deleted) {
        Ordering::Equal => None,
        Ordering::Greater => Some(page_index - 1),
        Ordering::Less => Some(page_index),
    }
}

fn remap_index_move(page_index: u32, from: u32, to: u32) -> u32 {
    if page_index == from {
        to
    } else if from < to && page_index > from && page_index <= to {
        page_index - 1
    } else if from > to && page_index >= to && page_index < from {
        page_index + 1
    } else {
        page_index
    }
}

pub(crate) fn remap_vec_delete(items: &mut Vec<Annotation>, deleted: u32) {
    items.retain_mut(|annot| {
        if let Some(next) = remap_index_delete(annot.page_index, deleted) {
            annot.page_index = next;
            true
        } else {
            false
        }
    });
}

pub(crate) fn collect_cascade_remove_indices(annotations: &[Annotation], id: &str) -> Vec<usize> {
    let mut to_remove = std::collections::HashSet::new();
    to_remove.insert(id.to_string());
    loop {
        let mut added = false;
        for annot in annotations {
            if !to_remove.contains(&annot.id)
                && annot
                    .in_reply_to
                    .as_deref()
                    .is_some_and(|p| to_remove.contains(p))
            {
                to_remove.insert(annot.id.clone());
                added = true;
            }
        }
        if !added {
            break;
        }
    }
    annotations
        .iter()
        .enumerate()
        .filter_map(|(idx, a)| to_remove.contains(&a.id).then_some(idx))
        .collect()
}

pub(crate) fn remap_vec_move(items: &mut [Annotation], from: u32, to: u32) {
    for annot in items {
        annot.page_index = remap_index_move(annot.page_index, from, to);
    }
}

fn rotate_point_cw(pt: Point, delta_degrees: u16) -> Point {
    match delta_degrees % 360 {
        90 => Point {
            x: (1.0 - pt.y).clamp(0.0, 1.0),
            y: pt.x.clamp(0.0, 1.0),
        },
        180 => Point {
            x: (1.0 - pt.x).clamp(0.0, 1.0),
            y: (1.0 - pt.y).clamp(0.0, 1.0),
        },
        270 => Point {
            x: pt.y.clamp(0.0, 1.0),
            y: (1.0 - pt.x).clamp(0.0, 1.0),
        },
        _ => pt,
    }
}

fn rotate_rect_cw(r: Rect, delta_degrees: u16) -> Rect {
    match delta_degrees % 360 {
        90 => Rect {
            x: (1.0 - (r.y + r.height)).clamp(0.0, 1.0),
            y: r.x.clamp(0.0, 1.0),
            width: r.height,
            height: r.width,
        },
        180 => Rect {
            x: (1.0 - (r.x + r.width)).clamp(0.0, 1.0),
            y: (1.0 - (r.y + r.height)).clamp(0.0, 1.0),
            width: r.width,
            height: r.height,
        },
        270 => Rect {
            x: r.y.clamp(0.0, 1.0),
            y: (1.0 - (r.x + r.width)).clamp(0.0, 1.0),
            width: r.height,
            height: r.width,
        },
        _ => r,
    }
}

fn rotate_annotation_cw(annot: &mut Annotation, delta_degrees: u16) {
    let deg = delta_degrees % 360;
    if deg == 0 {
        return;
    }
    annot.rect = rotate_rect_cw(annot.rect, deg);
    match &mut annot.kind {
        AnnotationKind::Highlight { quads }
        | AnnotationKind::Underline { quads }
        | AnnotationKind::StrikeOut { quads } => {
            for q in quads {
                *q = rotate_rect_cw(*q, deg);
            }
        }
        AnnotationKind::Ink { strokes, .. } => {
            for stroke in strokes {
                for pt in stroke {
                    *pt = rotate_point_cw(*pt, deg);
                }
            }
        }
        AnnotationKind::Arrow { start, end, .. } => {
            *start = rotate_point_cw(*start, deg);
            *end = rotate_point_cw(*end, deg);
        }
        AnnotationKind::Polygon { vertices, .. } => {
            for pt in vertices {
                *pt = rotate_point_cw(*pt, deg);
            }
        }
        AnnotationKind::Callout { anchor, knee, .. } => {
            *anchor = rotate_point_cw(*anchor, deg);
            *knee = rotate_point_cw(*knee, deg);
        }
        _ => {}
    }
}

pub(crate) fn remap_vec_rotate(items: &mut [Annotation], page_index: u32, delta_degrees: u16) {
    for annot in items {
        if annot.page_index == page_index {
            rotate_annotation_cw(annot, delta_degrees);
        }
    }
}

pub(crate) fn merge_annotations(
    existing: &[Annotation],
    incoming: Vec<Annotation>,
) -> Vec<Annotation> {
    let mut next = existing.to_vec();
    for annot in incoming {
        if let Some(slot) = next.iter_mut().find(|a| a.id == annot.id) {
            *slot = annot;
        } else {
            next.push(annot);
        }
    }
    next
}

#[derive(Debug, Clone, PartialEq)]
// Entries are few and bounded; boxing annotations would only add indirection.
#[allow(clippy::large_enum_variant)]
pub enum AnnotationCommand {
    Add {
        annotation: Annotation,
    },
    Remove {
        index: usize,
        annotation: Annotation,
    },
    RemoveBatch {
        items: Vec<(usize, Annotation)>,
    },
    Update {
        index: usize,
        previous: Annotation,
        next: Annotation,
    },
    ReplaceAll {
        previous: Vec<Annotation>,
        next: Vec<Annotation>,
    },
}

impl AnnotationCommand {
    pub fn remap_page_delete(&mut self, deleted: u32) -> bool {
        match self {
            Self::Remove { annotation, .. } | Self::Add { annotation } => {
                if let Some(next) = remap_index_delete(annotation.page_index, deleted) {
                    annotation.page_index = next;
                    true
                } else {
                    false
                }
            }
            Self::RemoveBatch { items } => {
                items.retain_mut(|(_, annotation)| {
                    if let Some(next) = remap_index_delete(annotation.page_index, deleted) {
                        annotation.page_index = next;
                        true
                    } else {
                        false
                    }
                });
                !items.is_empty()
            }
            Self::Update { previous, next, .. } => {
                let Some(prev_page) = remap_index_delete(previous.page_index, deleted) else {
                    return false;
                };
                let Some(next_page) = remap_index_delete(next.page_index, deleted) else {
                    return false;
                };
                previous.page_index = prev_page;
                next.page_index = next_page;
                true
            }
            Self::ReplaceAll { previous, next } => {
                remap_vec_delete(previous, deleted);
                remap_vec_delete(next, deleted);
                true
            }
        }
    }

    pub fn remap_page_move(&mut self, from: u32, to: u32) {
        match self {
            Self::Add { annotation } | Self::Remove { annotation, .. } => {
                annotation.page_index = remap_index_move(annotation.page_index, from, to);
            }
            Self::RemoveBatch { items } => {
                for (_, annotation) in items {
                    annotation.page_index = remap_index_move(annotation.page_index, from, to);
                }
            }
            Self::Update { previous, next, .. } => {
                previous.page_index = remap_index_move(previous.page_index, from, to);
                next.page_index = remap_index_move(next.page_index, from, to);
            }
            Self::ReplaceAll { previous, next } => {
                remap_vec_move(previous, from, to);
                remap_vec_move(next, from, to);
            }
        }
    }

    pub fn remap_page_rotate(&mut self, page_index: u32, delta_degrees: u16) {
        match self {
            Self::Add { annotation } | Self::Remove { annotation, .. } => {
                if annotation.page_index == page_index {
                    rotate_annotation_cw(annotation, delta_degrees);
                }
            }
            Self::RemoveBatch { items } => {
                for (_, annotation) in items {
                    if annotation.page_index == page_index {
                        rotate_annotation_cw(annotation, delta_degrees);
                    }
                }
            }
            Self::Update { previous, next, .. } => {
                if previous.page_index == page_index {
                    rotate_annotation_cw(previous, delta_degrees);
                }
                if next.page_index == page_index {
                    rotate_annotation_cw(next, delta_degrees);
                }
            }
            Self::ReplaceAll { previous, next } => {
                remap_vec_rotate(previous, page_index, delta_degrees);
                remap_vec_rotate(next, page_index, delta_degrees);
            }
        }
    }

    pub fn apply(&self, annotations: &mut Vec<Annotation>) {
        match self {
            Self::Add { annotation } => {
                annotations.push(annotation.clone());
            }
            Self::Remove { index, annotation } => {
                if annotations
                    .get(*index)
                    .is_some_and(|a| a.id == annotation.id)
                {
                    annotations.remove(*index);
                } else {
                    annotations.retain(|a| a.id != annotation.id);
                }
            }
            Self::RemoveBatch { items } => {
                for (index, annotation) in items.iter().rev() {
                    if annotations
                        .get(*index)
                        .is_some_and(|a| a.id == annotation.id)
                    {
                        annotations.remove(*index);
                    } else {
                        annotations.retain(|a| a.id != annotation.id);
                    }
                }
            }
            Self::Update { index, next, .. } => {
                if let Some(slot) = annotations.get_mut(*index).filter(|a| a.id == next.id) {
                    *slot = next.clone();
                } else if let Some(slot) = annotations.iter_mut().find(|a| a.id == next.id) {
                    *slot = next.clone();
                }
            }
            Self::ReplaceAll { next, .. } => {
                annotations.clone_from(next);
            }
        }
    }

    pub fn revert(&self, annotations: &mut Vec<Annotation>) {
        match self {
            Self::Add { annotation } => {
                if annotations.last().is_some_and(|a| a.id == annotation.id) {
                    annotations.pop();
                } else {
                    annotations.retain(|a| a.id != annotation.id);
                }
            }
            Self::Remove { index, annotation } => {
                let target = (*index).min(annotations.len());
                annotations.insert(target, annotation.clone());
            }
            Self::RemoveBatch { items } => {
                for (index, annotation) in items {
                    let target = (*index).min(annotations.len());
                    annotations.insert(target, annotation.clone());
                }
            }
            Self::Update {
                index, previous, ..
            } => {
                if let Some(slot) = annotations.get_mut(*index).filter(|a| a.id == previous.id) {
                    *slot = previous.clone();
                } else if let Some(slot) = annotations.iter_mut().find(|a| a.id == previous.id) {
                    *slot = previous.clone();
                }
            }
            Self::ReplaceAll { previous, .. } => {
                annotations.clone_from(previous);
            }
        }
    }
}
