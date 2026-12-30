use std::collections::HashSet;

use super::increment_parse::{DictEntries, get_entry, has_entry, parse_top_level_dict_entries};
use super::increment_policy::{
    IncrementChangeCategory, collect_indirect_refs_in_body, entries_equal_except, is_dss_or_vri,
    is_non_sig_form_fill_widget, is_sig_dict, is_sig_widget,
};
use super::prev_index::PrevObjectIndex;

pub(super) enum ObjectClassification {
    Allowed {
        category: IncrementChangeCategory,
        affects_visual: bool,
    },
    FormFillReview,
    Unclassified {
        affects_visual: bool,
    },
}

fn is_allowed_catalog_update(
    prev_pdf: &[u8],
    index: &PrevObjectIndex,
    obj_num: u32,
    entries: &DictEntries<'_>,
) -> Option<(IncrementChangeCategory, bool)> {
    for forbidden in [b"/OpenAction".as_slice(), b"/JS", b"/JavaScript", b"/AA"] {
        if has_entry(entries, forbidden) {
            return None;
        }
    }
    let prev_body = index.get_body(prev_pdf, obj_num)?;
    let (prev_entries, None) = parse_top_level_dict_entries(prev_body)? else {
        return None;
    };
    if !entries_equal_except(&prev_entries, entries, &[b"/DSS", b"/AcroForm", b"/Perms"]) {
        return None;
    }
    let changed_acro_or_perms = get_entry(&prev_entries, b"/AcroForm")
        != get_entry(entries, b"/AcroForm")
        || get_entry(&prev_entries, b"/Perms") != get_entry(entries, b"/Perms");
    if changed_acro_or_perms {
        Some((IncrementChangeCategory::SubsequentSignature, false))
    } else {
        Some((IncrementChangeCategory::LtvDss, false))
    }
}

fn is_allowed_page_update(
    prev_pdf: &[u8],
    index: &PrevObjectIndex,
    obj_num: u32,
    entries: &DictEntries<'_>,
) -> bool {
    let Some(prev_body) = index.get_body(prev_pdf, obj_num) else {
        return false;
    };
    let Some((prev_entries, None)) = parse_top_level_dict_entries(prev_body) else {
        return false;
    };
    entries_equal_except(&prev_entries, entries, &[b"/Annots"])
}

fn is_allowed_acroform_update(
    prev_pdf: &[u8],
    index: &PrevObjectIndex,
    obj_num: u32,
    entries: &DictEntries<'_>,
    has_stream: bool,
) -> bool {
    if has_stream || !has_entry(entries, b"/Fields") {
        return false;
    }
    if has_entry(entries, b"/V") || has_entry(entries, b"/DV") || has_entry(entries, b"/RV") {
        return false;
    }
    if let Some(prev_body) = index.get_body(prev_pdf, obj_num) {
        return parse_top_level_dict_entries(prev_body).is_some_and(
            |(prev_entries, prev_stream)| {
                prev_stream.is_none() && has_entry(&prev_entries, b"/Fields")
            },
        );
    }
    has_entry(entries, b"/SigFlags")
}

fn is_allowed_xref_stream(
    prev_pdf: &[u8],
    index: &PrevObjectIndex,
    obj_num: u32,
    obj_abs_offset: usize,
    entries: &DictEntries<'_>,
    has_stream: bool,
    startxref_offsets: &HashSet<usize>,
) -> bool {
    // Reject spoofed /Type /XRef objects that overwrite existing objects or aren't at startxref (#642).
    has_stream
        && index.get_body(prev_pdf, obj_num).is_none()
        && startxref_offsets.contains(&obj_abs_offset)
        && has_entry(entries, b"/Size")
        && has_entry(entries, b"/W")
        && has_entry(entries, b"/Root")
        && has_entry(entries, b"/Length")
}

pub(super) fn collect_dss_stream_refs(objs: &[(u32, usize, &[u8])]) -> HashSet<u32> {
    let mut refs = HashSet::new();
    for &(_, _, body) in objs {
        if let Some((entries, stream_start)) = parse_top_level_dict_entries(body)
            && is_dss_or_vri(&entries, stream_start.is_some())
        {
            collect_indirect_refs_in_body(body, &mut refs);
        }
    }
    refs
}

const MAX_DSS_STREAM_INFLATE: usize = 4 * 1024 * 1024;

fn extract_stream_payload<'a>(
    body: &'a [u8],
    stream_start: usize,
    entries: &DictEntries<'_>,
) -> Option<&'a [u8]> {
    if let Some(len_bytes) = get_entry(entries, b"/Length")
        && let Ok(len_str) = std::str::from_utf8(len_bytes)
        && let Ok(len) = len_str.trim().parse::<usize>()
    {
        let end = stream_start.checked_add(len)?;
        return (end <= body.len()).then_some(&body[stream_start..end]);
    }
    let rel = super::find_subslice(&body[stream_start..], b"endstream", 0)?;
    let mut payload = &body[stream_start..stream_start + rel];
    if payload.ends_with(b"\r\n") {
        payload = &payload[..payload.len() - 2];
    } else if payload.ends_with(b"\n") || payload.ends_with(b"\r") {
        payload = &payload[..payload.len() - 1];
    }
    Some(payload)
}

fn is_complete_der_sequence(bytes: &[u8]) -> bool {
    crate::x509::read_tlv(bytes).is_some_and(|tlv| tlv.tag == 0x30 && tlv.rest.is_empty())
}

fn is_allowed_dss_stream(
    prev_pdf: &[u8],
    index: &PrevObjectIndex,
    obj_num: u32,
    body: &[u8],
    stream_start: usize,
    entries: &DictEntries<'_>,
    dss_refs: &HashSet<u32>,
) -> bool {
    if index.get_body(prev_pdf, obj_num).is_some() || !dss_refs.contains(&obj_num) {
        return false;
    }
    let Some(payload) = extract_stream_payload(body, stream_start, entries) else {
        return false;
    };
    match get_entry(entries, b"/Filter") {
        None => is_complete_der_sequence(payload),
        Some(b"/FlateDecode" | b"/Fl") => {
            if has_entry(entries, b"/DecodeParms") {
                return false;
            }
            crate::zlib_inflate::zlib_inflate(payload, MAX_DSS_STREAM_INFLATE)
                .is_ok_and(|decoded| is_complete_der_sequence(&decoded))
        }
        Some(_) => false,
    }
}

fn is_allowed_sig_widget_update(prev_pdf: &[u8], index: &PrevObjectIndex, obj_num: u32) -> bool {
    let Some(prev_body) = index.get_body(prev_pdf, obj_num) else {
        return true;
    };
    parse_top_level_dict_entries(prev_body).is_some_and(|(prev_entries, prev_stream)| {
        prev_stream.is_none()
            && is_sig_widget(&prev_entries, false)
            && !has_entry(&prev_entries, b"/V")
    })
}

fn classify_typed_object(
    prev_pdf: &[u8],
    index: &PrevObjectIndex,
    obj_num: u32,
    obj_abs_offset: usize,
    entries: &DictEntries<'_>,
    has_stream: bool,
    startxref_offsets: &HashSet<usize>,
) -> Option<ObjectClassification> {
    let obj_type = get_entry(entries, b"/Type")?;
    match obj_type {
        b"/Pages" => Some(ObjectClassification::Unclassified {
            affects_visual: true,
        }),
        b"/Catalog" => {
            if has_stream {
                return Some(ObjectClassification::Unclassified {
                    affects_visual: false,
                });
            }
            Some(
                match is_allowed_catalog_update(prev_pdf, index, obj_num, entries) {
                    Some((category, affects_visual)) => ObjectClassification::Allowed {
                        category,
                        affects_visual,
                    },
                    None => ObjectClassification::Unclassified {
                        affects_visual: false,
                    },
                },
            )
        }
        b"/Page" => Some(
            if !has_stream && is_allowed_page_update(prev_pdf, index, obj_num, entries) {
                ObjectClassification::Allowed {
                    category: IncrementChangeCategory::SubsequentSignature,
                    affects_visual: true,
                }
            } else {
                ObjectClassification::Unclassified {
                    affects_visual: true,
                }
            },
        ),
        b"/XRef" => Some(
            if is_allowed_xref_stream(
                prev_pdf,
                index,
                obj_num,
                obj_abs_offset,
                entries,
                has_stream,
                startxref_offsets,
            ) {
                ObjectClassification::Allowed {
                    category: IncrementChangeCategory::StructuralXref,
                    affects_visual: false,
                }
            } else {
                ObjectClassification::Unclassified {
                    affects_visual: false,
                }
            },
        ),
        _ => None,
    }
}

pub(super) fn classify_object(
    prev_pdf: &[u8],
    index: &PrevObjectIndex,
    obj_num: u32,
    obj_abs_offset: usize,
    body: &[u8],
    dss_refs: &HashSet<u32>,
    startxref_offsets: &HashSet<usize>,
) -> ObjectClassification {
    let Some((entries, stream_start)) = parse_top_level_dict_entries(body) else {
        return ObjectClassification::Unclassified {
            affects_visual: false,
        };
    };
    let has_stream = stream_start.is_some();
    if let Some(cls) = classify_typed_object(
        prev_pdf,
        index,
        obj_num,
        obj_abs_offset,
        &entries,
        has_stream,
        startxref_offsets,
    ) {
        return cls;
    }
    if is_sig_dict(&entries, has_stream) {
        return if index.get_body(prev_pdf, obj_num).is_none() {
            ObjectClassification::Allowed {
                category: IncrementChangeCategory::SubsequentSignature,
                affects_visual: false,
            }
        } else {
            ObjectClassification::Unclassified {
                affects_visual: false,
            }
        };
    }
    if is_sig_widget(&entries, has_stream) {
        return if is_allowed_sig_widget_update(prev_pdf, index, obj_num) {
            ObjectClassification::Allowed {
                category: IncrementChangeCategory::SubsequentSignature,
                affects_visual: false,
            }
        } else {
            ObjectClassification::Unclassified {
                affects_visual: true,
            }
        };
    }
    if is_non_sig_form_fill_widget(&entries, has_stream) {
        return ObjectClassification::FormFillReview;
    }
    if is_dss_or_vri(&entries, has_stream) {
        let allowed = match index.get_body(prev_pdf, obj_num) {
            Some(prev_body) => parse_top_level_dict_entries(prev_body)
                .is_some_and(|(pe, ps)| ps.is_none() && is_dss_or_vri(&pe, false)),
            None => true,
        };
        return if allowed {
            ObjectClassification::Allowed {
                category: IncrementChangeCategory::LtvDss,
                affects_visual: false,
            }
        } else {
            ObjectClassification::Unclassified {
                affects_visual: false,
            }
        };
    }
    if is_allowed_acroform_update(prev_pdf, index, obj_num, &entries, has_stream) {
        return ObjectClassification::Allowed {
            category: IncrementChangeCategory::SubsequentSignature,
            affects_visual: false,
        };
    }
    if stream_start.is_some_and(|ds| {
        is_allowed_dss_stream(prev_pdf, index, obj_num, body, ds, &entries, dss_refs)
    }) {
        return ObjectClassification::Allowed {
            category: IncrementChangeCategory::LtvDss,
            affects_visual: false,
        };
    }
    let affects_visual = has_stream
        || get_entry(&entries, b"/Subtype") == Some(b"/Widget")
        || has_entry(&entries, b"/AP");
    ObjectClassification::Unclassified { affects_visual }
}
