use crate::annotation::Annotation;

#[derive(Debug, Clone, PartialEq)]
pub enum AnnotationCommand {
    Add {
        annotation: Annotation,
    },
    Remove {
        index: usize,
        annotation: Annotation,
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
