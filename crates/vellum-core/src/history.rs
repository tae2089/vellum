use std::cmp::Ordering;

use crate::annotation::Annotation;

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

#[derive(Debug, Clone, PartialEq)]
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
