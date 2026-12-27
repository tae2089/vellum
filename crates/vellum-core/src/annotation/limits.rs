use serde::{Deserialize, Deserializer, de::Error};

use super::{
    Annotation, AnnotationCommand, AnnotationKind, MAX_ANNOTATIONS, MAX_TOTAL_IMAGE_BYTES,
};
use crate::image_url::sanitize_annotation_image;

// Count the same stored URL bytes for both signatures and stamps, including
// the data URL prefix. No need to clone image strings to check a proposed edit.
pub(super) fn check<'a>(
    items: impl IntoIterator<Item = &'a Annotation>,
) -> Result<(), &'static str> {
    let mut remaining = MAX_TOTAL_IMAGE_BYTES;
    for (index, item) in items.into_iter().enumerate() {
        if index >= MAX_ANNOTATIONS {
            return Err("annotation count limit exceeded");
        }
        if let AnnotationKind::Signature {
            image_data_url: Some(url),
        }
        | AnnotationKind::Stamp {
            image_data_url: Some(url),
            ..
        } = &item.kind
        {
            remaining = remaining
                .checked_sub(url.len())
                .ok_or("total annotation image size limit exceeded")?;
        }
    }
    Ok(())
}

pub(super) fn prepare(items: &mut [Annotation]) -> Result<(), &'static str> {
    if items.len() > MAX_ANNOTATIONS {
        return Err("annotation count limit exceeded");
    }
    for item in items.iter_mut() {
        sanitize_annotation_image(item);
    }
    check(items.iter())
}

pub(super) fn deserialize_annotations<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<Annotation>, D::Error> {
    let mut items = Vec::deserialize(deserializer)?;
    prepare(&mut items).map_err(D::Error::custom)?;
    Ok(items)
}

pub(super) fn check_update(
    current: &[Annotation],
    index: usize,
    replacement: &Annotation,
) -> Result<(), &'static str> {
    check(
        current
            .iter()
            .enumerate()
            .map(|(i, item)| if i == index { replacement } else { item }),
    )
}

// Page deletion can remove individual commands or shift indices. Check growth
// against the current state before moving a command between history stacks.
pub(super) fn can_replay(current: &[Annotation], command: &AnnotationCommand, undo: bool) -> bool {
    match command {
        AnnotationCommand::Add { annotation } if !undo => {
            check(current.iter().chain([annotation])).is_ok()
        }
        AnnotationCommand::Remove { annotation, .. } if undo => {
            check(current.iter().chain([annotation])).is_ok()
        }
        AnnotationCommand::RemoveBatch { items } if undo => {
            check(current.iter().chain(items.iter().map(|(_, item)| item))).is_ok()
        }
        AnnotationCommand::Update {
            index,
            previous,
            next,
        } => {
            let replacement = if undo { previous } else { next };
            let target = if current.get(*index).is_some_and(|a| a.id == replacement.id) {
                Some(*index)
            } else {
                current.iter().position(|a| a.id == replacement.id)
            };
            target.is_none_or(|i| check_update(current, i, replacement).is_ok())
        }
        // Both ReplaceAll snapshots were validated on entry. Other operations
        // only remove items, and page remapping never adds images.
        _ => true,
    }
}
