//! Single-pass pure-Rust post-redaction scrub (`/Info`, XMP `/Metadata`, `/Outlines`,
//! `/Thumb`, `/PieceInfo`, `/Alt`, marked-content, AcroForm/annotation display keys, detached
//! Chrome links, `/StructElem /OBJR`, `/ParentTree /Nums`), classic-xref rebuild, and
//! location-classified integrity verification (#3957, #3958, #3959, #3968). Zero `unsafe`.

mod annot_scrub;
pub(crate) mod dict_scan;
mod meta_scrub;
mod meta_side_helpers;
mod pattern_scan;
mod rebuild;
mod remaining_scan;
mod remaining_terms;
mod resource_prune;
pub(crate) mod stream_filters;
mod struct_scrub;
mod text_scrub;
mod types;
pub(crate) mod unpack;
pub(crate) mod unpack_xref;
mod verify_classify;
mod verify_cmap;
mod verify_integrity;
mod verify_ops;

use std::collections::{BTreeMap, BTreeSet};

use annot_scrub::{AnnotScrubResult, scrub_annots_in_place};
use dict_scan::has_dict_key_recursive;
use meta_scrub::{SideScrubStats, scrub_side_copies_in_place};
use meta_side_helpers::finalize_side_warnings;
use rebuild::{filter_reachable, rebuild_classic_pdf, verify_cleaned_annot_map};
pub use remaining_scan::RemainingLocation;
use remaining_scan::scan_remaining_locations;
pub use types::{PostRedactOutput, PostRedactReport, PostRedactRequest};
use types::{error_output, unchanged_output};
use unpack::{
    EncryptionState, PdfObjEntry, detect_encryption_state, parse_top_level_objects,
    unpack_pdf_for_redaction_scrub,
};
use verify_integrity::verify_integrity_single_pass;
pub use verify_integrity::{IntegrityReport, NonBodyLeak, NonBodyUninspected};

fn dedup_strings(items: Vec<String>) -> Vec<String> {
    let mut seen = BTreeSet::new();
    items
        .into_iter()
        .filter(|s| seen.insert(s.clone()))
        .collect()
}

fn build_integrity_for_bytes(
    pdf_bytes: &[u8],
    enc_state: EncryptionState,
    entries: &BTreeMap<u32, PdfObjEntry>,
    req: &PostRedactRequest,
) -> Option<IntegrityReport> {
    if !req.verify_integrity {
        return None;
    }
    let ignored: BTreeSet<u32> = req.ignore_stream_obj_nums.iter().copied().collect();
    Some(verify_integrity_single_pass(
        pdf_bytes,
        enc_state,
        entries,
        &req.verify_terms,
        &ignored,
    ))
}

fn map_from_top_level(top_level: Vec<PdfObjEntry>) -> BTreeMap<u32, PdfObjEntry> {
    top_level.into_iter().map(|e| (e.obj_num, e)).collect()
}

fn run_remaining_if_requested(
    pdf_bytes: &[u8],
    entries: &BTreeMap<u32, PdfObjEntry>,
    root_id: u32,
    req: &PostRedactRequest,
) -> Vec<RemainingLocation> {
    if !req.scan_remaining_locations {
        return Vec::new();
    }
    let root = if root_id > 0 {
        root_id
    } else {
        let tr = unpack::read_trailer_refs_from_bytes(pdf_bytes).0;
        if tr > 0 {
            tr
        } else {
            entries
                .values()
                .find(|e| {
                    dict_scan::get_dict_entry_value(&e.dict, "/Type").as_deref() == Some("/XRef")
                })
                .and_then(|e| dict_scan::get_dict_entry_value(&e.dict, "/Root"))
                .and_then(|v| dict_scan::parse_single_ref(&v))
                .unwrap_or(0)
        }
    };
    scan_remaining_locations(
        entries,
        root,
        &req.redacted_tokens,
        &req.exclude_remaining_terms,
    )
}

fn handle_verify_only(
    pdf_bytes: &[u8],
    enc_state: EncryptionState,
    top_level: Vec<PdfObjEntry>,
    req: &PostRedactRequest,
) -> PostRedactOutput {
    let entries = if req.verify_integrity && enc_state != EncryptionState::Encrypted {
        unpack_pdf_for_redaction_scrub(
            pdf_bytes,
            top_level.clone(),
            "redaction verification",
            false,
        )
        .map_or_else(|_| map_from_top_level(top_level), |u| u.entries)
    } else {
        map_from_top_level(top_level)
    };
    let locs = if enc_state == EncryptionState::Encrypted {
        Vec::new()
    } else {
        run_remaining_if_requested(pdf_bytes, &entries, 0, req)
    };
    unchanged_output(
        Vec::new(),
        build_integrity_for_bytes(pdf_bytes, enc_state, &entries, req),
        locs,
    )
}

fn finalize_rebuilt_pdf(
    unpacked: &mut unpack::UnpackedPdf,
    field_set: &BTreeSet<String>,
    annot_set: &BTreeSet<String>,
    removed_obj_nums: &BTreeSet<u32>,
    req: &PostRedactRequest,
    annot_active: bool,
) -> Result<(Vec<u8>, usize), String> {
    let roots = if unpacked.info_obj_num > 0 {
        vec![unpacked.root_obj_num, unpacked.info_obj_num]
    } else {
        vec![unpacked.root_obj_num]
    };
    let reachable = filter_reachable(&unpacked.entries, &roots);
    let kept_order: Vec<u32> = unpacked
        .order
        .iter()
        .copied()
        .filter(|id| reachable.contains(id))
        .collect();
    let removed_orphans = unpacked.entries.len().saturating_sub(kept_order.len());
    unpacked.entries.retain(|id, _| reachable.contains(id));

    if req.scrub_side_copies {
        for (&id, entry) in &unpacked.entries {
            if has_dict_key_recursive(&entry.dict, "/Thumb") {
                return Err(format!(
                    "Page thumbnail (/Thumb) remained in object {id} after redaction cleanup."
                ));
            }
        }
    }
    if annot_active {
        verify_cleaned_annot_map(&unpacked.entries, field_set, annot_set, removed_obj_nums)?;
    }
    let bytes = rebuild_classic_pdf(
        &unpacked.entries,
        &kept_order,
        unpacked.root_obj_num,
        unpacked.info_obj_num,
    );
    Ok((bytes, removed_orphans))
}

fn should_rebuild_after_scrub(
    unpacked: &mut unpack::UnpackedPdf,
    req: &PostRedactRequest,
    side_changed: bool,
    annot_res: &AnnotScrubResult,
) -> bool {
    let pruned_resources = req.scrub_side_copies
        && resource_prune::prune_unused_resources_in_place(
            &mut unpacked.entries,
            unpacked.root_obj_num,
            req.preserve_metadata,
        );
    let has_orphans = req.scrub_side_copies
        && filter_reachable(
            &unpacked.entries,
            &[unpacked.root_obj_num, unpacked.info_obj_num],
        )
        .len()
            < unpacked.entries.len();
    side_changed
        || annot_res.changed
        || pruned_resources
        || has_orphans
        || (unpacked.was_compressed
            && (req.scrub_side_copies
                || req.prune_unreachable_annots
                || !annot_res.removed_obj_nums.is_empty()))
}

fn run_unencrypted_scrub(
    pdf_bytes: &[u8],
    enc_state: EncryptionState,
    mut unpacked: unpack::UnpackedPdf,
    req: &PostRedactRequest,
    annot_active: bool,
) -> PostRedactOutput {
    if unpacked.root_obj_num == 0 {
        return unchanged_output(
            Vec::new(),
            build_integrity_for_bytes(pdf_bytes, enc_state, &unpacked.entries, req),
            Vec::new(),
        );
    }
    let mut side_stats = if req.scrub_side_copies {
        scrub_side_copies_in_place(
            &mut unpacked.entries,
            &unpacked.order,
            unpacked.root_obj_num,
            unpacked.info_obj_num,
            &req.redacted_tokens,
            req.preserve_metadata,
        )
    } else {
        SideScrubStats::default()
    };
    let field_set: BTreeSet<String> = req.redacted_field_names.iter().cloned().collect();
    let annot_set: BTreeSet<String> = req.redacted_annot_names.iter().cloned().collect();
    let annot_res = if annot_active {
        scrub_annots_in_place(
            &mut unpacked.entries,
            &field_set,
            &annot_set,
            req.prune_unreachable_annots,
        )
    } else {
        AnnotScrubResult {
            scrubbed_objects: 0,
            changed: false,
            removed_obj_nums: BTreeSet::new(),
        }
    };
    let should_rebuild =
        should_rebuild_after_scrub(&mut unpacked, req, side_stats.changed, &annot_res);
    let (final_bytes, removed_orphans) = if should_rebuild {
        match finalize_rebuilt_pdf(
            &mut unpacked,
            &field_set,
            &annot_set,
            &annot_res.removed_obj_nums,
            req,
            annot_active,
        ) {
            Ok(pair) => pair,
            Err(msg) => return error_output("PAGE_OPERATION_FAILED", msg),
        }
    } else {
        (Vec::new(), 0)
    };
    let verify_slice = if should_rebuild {
        final_bytes.as_slice()
    } else {
        pdf_bytes
    };
    if req.scrub_side_copies {
        finalize_side_warnings(verify_slice, &req.redacted_tokens, &mut side_stats);
    }
    let integrity = build_integrity_for_bytes(verify_slice, enc_state, &unpacked.entries, req);
    let remaining_locations = if req.scan_remaining_locations {
        scan_remaining_locations(
            &unpacked.entries,
            unpacked.root_obj_num,
            &req.redacted_tokens,
            &req.exclude_remaining_terms,
        )
    } else {
        Vec::new()
    };
    PostRedactOutput {
        report: PostRedactReport {
            ok: true,
            error_code: None,
            error_message: None,
            changed: should_rebuild,
            warnings: dedup_strings(side_stats.warnings),
            scrubbed_thumb_count: side_stats.scrubbed_thumb_count,
            scrubbed_piece_info_count: side_stats.scrubbed_piece_info_count,
            scrubbed_alt_count: side_stats.scrubbed_alt_count,
            scrubbed_annot_objects: annot_res.scrubbed_objects,
            removed_orphans,
            integrity,
            remaining_locations,
        },
        pdf_bytes: final_bytes,
    }
}

/// Runs side-copy metadata scrubbing, annotation/form/structure-tree cleanup, classic-xref
/// serialization, and location-classified integrity verification in a single pass.
#[must_use]
pub fn scrub_and_verify_redacted_pdf(
    pdf_bytes: &[u8],
    req: &PostRedactRequest,
) -> PostRedactOutput {
    let top_level = parse_top_level_objects(pdf_bytes);
    let enc_state = detect_encryption_state(pdf_bytes, &top_level);
    let annot_active = req.scrub_annots
        && (!req.redacted_field_names.is_empty()
            || !req.redacted_annot_names.is_empty()
            || req.prune_unreachable_annots);
    if annot_active && enc_state == EncryptionState::Unknown {
        return error_output(
            "PAGE_OPERATION_FAILED",
            "Cannot verify annotation redaction cleanup: PDF encryption status could not be determined.",
        );
    }
    if annot_active && enc_state == EncryptionState::Encrypted {
        return error_output(
            "PAGE_OPERATION_FAILED",
            "Cannot clean annotation display data from an encrypted PDF without decrypting first.",
        );
    }
    if !req.scrub_side_copies && !annot_active {
        return handle_verify_only(pdf_bytes, enc_state, top_level, req);
    }
    if enc_state != EncryptionState::Unencrypted {
        let warnings = if req.scrub_side_copies {
            vec!["Encrypted or unparseable PDF detected; side-copy scrub skipped.".to_string()]
        } else {
            Vec::new()
        };
        let entries = map_from_top_level(top_level);
        return unchanged_output(
            warnings,
            build_integrity_for_bytes(pdf_bytes, enc_state, &entries, req),
            Vec::new(),
        );
    }
    let label = if annot_active {
        "annotation redaction cleanup"
    } else {
        "side-copy metadata scrub"
    };
    let unpacked = match unpack_pdf_for_redaction_scrub(pdf_bytes, top_level, label, annot_active) {
        Ok(u) => u,
        Err(msg) => return error_output("PAGE_OPERATION_FAILED", msg),
    };
    run_unencrypted_scrub(pdf_bytes, enc_state, unpacked, req, annot_active)
}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_round2;
