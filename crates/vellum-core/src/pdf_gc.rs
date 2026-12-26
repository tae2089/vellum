mod document;
mod syntax;

use document::Document;
use std::collections::{BTreeSet, HashMap, VecDeque};

use serde::{Deserialize, Serialize};

use crate::sha256::{Sha256, digest_hex};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateStreamMapping {
    pub duplicate_obj: u32,
    pub canonical_obj: u32,
    pub sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfGcReport {
    pub total_objects: usize,
    pub reachable_objects: usize,
    pub unreachable_object_numbers: Vec<u32>,
    pub duplicate_streams: Vec<DuplicateStreamMapping>,
}

fn reachable(doc: &Document) -> Option<BTreeSet<u32>> {
    let mut visited = BTreeSet::new();
    let mut queue = VecDeque::from(doc.roots.clone());
    while let Some((id, generation)) = queue.pop_front() {
        let object = doc.objects.get(&id)?;
        if object.generation != generation {
            return None;
        }
        if visited.insert(id) {
            queue.extend(&object.fields.refs);
        }
    }
    Some(visited)
}

type StreamEntry<'a> = (u32, u16, &'a [u8], &'a [u8]);

fn duplicates(doc: &Document, visited: &BTreeSet<u32>) -> Vec<DuplicateStreamMapping> {
    // Two-stage length bucketing skips hashing unique-length streams (#1412).
    let mut by_length: HashMap<usize, Vec<StreamEntry<'_>>> = HashMap::new();
    for &id in visited {
        let object = &doc.objects[&id];
        if let Some((dictionary, data)) = object.stream {
            by_length.entry(data.len()).or_default().push((
                id,
                object.generation,
                dictionary,
                data,
            ));
        }
    }

    let mut mappings = Vec::new();
    for bucket in by_length.into_values().filter(|b| b.len() > 1) {
        let mut canonical = HashMap::new();
        for (id, generation, dictionary, data) in bucket {
            let mut hasher = Sha256::new();
            hasher.update(data);
            let digest = hasher.finalize();
            // The digest only selects a candidate. Literal whitespace and
            // trailing newlines in the declared byte range are significant.
            let (original, bytes) = canonical
                .entry((generation, dictionary, digest))
                .or_insert((id, data));
            if *original != id && *bytes == data {
                mappings.push(DuplicateStreamMapping {
                    duplicate_obj: id,
                    canonical_obj: *original,
                    sha256: digest_hex(&digest),
                });
            }
        }
    }
    mappings.sort_by_key(|m| m.duplicate_obj);
    mappings
}

/// Report removable objects only for an unambiguous, fully traversable
/// document. An incomplete analysis proposes no deletions or stream merges.
#[must_use]
pub fn analyze_pdf_gc(pdf_bytes: &[u8]) -> PdfGcReport {
    let mut doc = Document::default();
    let analysis = doc.read(pdf_bytes).and_then(|()| reachable(&doc));
    let total_objects = doc.objects.len();
    let Some(visited) = analysis else {
        return PdfGcReport {
            total_objects,
            reachable_objects: total_objects,
            unreachable_object_numbers: Vec::new(),
            duplicate_streams: Vec::new(),
        };
    };
    PdfGcReport {
        total_objects,
        reachable_objects: visited.len(),
        unreachable_object_numbers: doc
            .objects
            .keys()
            .copied()
            .filter(|id| !visited.contains(id))
            .collect(),
        duplicate_streams: duplicates(&doc, &visited),
    }
}
