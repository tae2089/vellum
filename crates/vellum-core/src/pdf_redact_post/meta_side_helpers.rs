//! Marked-content `/Alt`/`/ActualText` scrubbing, XMP stream handling, and warning finalization.

use crate::pdf_type3_redact::pdf_parse::{find_subslice, latin1_to_string, string_to_latin1};
use crate::zlib_deflate::zlib_deflate;
use crate::zlib_inflate::zlib_inflate;

use super::dict_scan::{get_dict_entry_value, scan_dict_spans, strip_balanced_dict_entry};
use super::meta_scrub::SideScrubStats;
use super::text_scrub::{
    decode_pdf_metadata_string, decode_utf16_be, decode_utf16_le, find_token_spans_with_boundary,
};
use super::text_xml_scrub::scrub_xmp_xml_text;

const MAX_XMP_INFLATE_BYTES: usize = 16 * 1024 * 1024;

pub(crate) fn is_pdf_string_token(raw: &str) -> bool {
    let t = raw.trim();
    (t.starts_with('(') && t.ends_with(')'))
        || (t.starts_with('<') && !t.starts_with("<<") && t.ends_with('>'))
}

fn decode_xmp_bytes(raw: &[u8]) -> String {
    if raw.starts_with(&[0xfe, 0xff]) {
        decode_utf16_be(&raw[2..])
    } else if raw.starts_with(&[0xff, 0xfe]) {
        decode_utf16_le(&raw[2..])
    } else if raw.starts_with(&[0xef, 0xbb, 0xbf]) {
        String::from_utf8_lossy(&raw[3..]).into_owned()
    } else {
        String::from_utf8_lossy(raw).into_owned()
    }
}

pub(crate) fn scrub_xmp_stream(
    dict: &str,
    stream: &[u8],
    tokens: &[String],
    stats: &mut SideScrubStats,
) -> Option<Vec<u8>> {
    let filter = get_dict_entry_value(dict, "/Filter");
    let is_plain = filter.is_none();
    let is_flate = matches!(filter.as_deref(), Some("/FlateDecode" | "[/FlateDecode]"));
    if !is_plain && !is_flate {
        return None;
    }
    let inflated = if is_flate {
        zlib_inflate(stream, MAX_XMP_INFLATE_BYTES).ok()?
    } else {
        stream.to_vec()
    };
    let (next_xml, hits) = scrub_xmp_xml_text(&decode_xmp_bytes(&inflated), tokens);
    if hits.is_empty() {
        return None;
    }
    stats.changed = true;
    stats.warnings.push(format!(
        "Scrubbed redacted text \"{}\" from PDF XMP /Metadata.",
        hits[0]
    ));
    let enc = next_xml.into_bytes();
    Some(if is_flate { zlib_deflate(&enc) } else { enc })
}

pub(crate) fn strip_alt_keys_if_matching(dict: &str, tokens: &[String]) -> (String, usize) {
    let mut out = dict.to_string();
    let mut removed = 0usize;
    for key in ["/Alt", "/ActualText", "/E"] {
        let Some(val) = get_dict_entry_value(&out, key) else {
            continue;
        };
        if !is_pdf_string_token(&val) {
            continue;
        }
        let decoded = decode_pdf_metadata_string(&val);
        let hit = tokens.iter().any(|t| {
            !find_token_spans_with_boundary(&decoded, t).is_empty()
                || !find_token_spans_with_boundary(&val, t).is_empty()
        });
        if !hit {
            continue;
        }
        let (next, rem) = strip_balanced_dict_entry(&out, key);
        out = next;
        removed += rem;
    }
    (out, removed)
}

pub(crate) fn scrub_marked_content_stream(
    dict: &str,
    stream: &[u8],
    tokens: &[String],
    warnings: &mut Vec<String>,
) -> Option<(Vec<u8>, usize)> {
    let is_flate =
        get_dict_entry_value(dict, "/Filter").is_some_and(|f| f.contains("/FlateDecode"));
    let raw = if is_flate {
        if let Ok(v) = zlib_inflate(stream, MAX_XMP_INFLATE_BYTES) {
            v
        } else {
            warnings.push(
                "Compressed content stream exceeded safety limit; manual review recommended."
                    .to_string(),
            );
            return None;
        }
    } else {
        stream.to_vec()
    };
    let text = latin1_to_string(&raw);
    if !text.contains("/Alt") && !text.contains("/ActualText") {
        return None;
    }
    let bytes = string_to_latin1(&text);
    let mut out = Vec::with_capacity(bytes.len());
    let mut cursor = 0usize;
    let mut scrubbed = 0usize;
    for span in scan_dict_spans(&text) {
        if span.decoded_key != "/Alt" && span.decoded_key != "/ActualText" {
            continue;
        }
        let val = latin1_to_string(&bytes[span.val_start..span.val_end])
            .trim()
            .to_string();
        if !is_pdf_string_token(&val) {
            continue;
        }
        let decoded = decode_pdf_metadata_string(&val);
        let hit = tokens.iter().any(|t| {
            !find_token_spans_with_boundary(&decoded, t).is_empty()
                || !find_token_spans_with_boundary(&val, t).is_empty()
        });
        if !hit || span.val_start < cursor {
            continue;
        }
        out.extend_from_slice(&bytes[cursor..span.val_start]);
        out.extend_from_slice(if val.starts_with('<') { b"<>" } else { b"()" });
        cursor = span.val_end;
        scrubbed += 1;
    }
    if scrubbed == 0 {
        return None;
    }
    out.extend_from_slice(&bytes[cursor..]);
    let kind = if is_flate {
        "compressed stream"
    } else {
        "content-stream marked content"
    };
    warnings.push(format!(
        "Scrubbed {scrubbed} marked-content Alt/ActualText entr{} inside {kind}.",
        if scrubbed == 1 { "y" } else { "ies" }
    ));
    Some((if is_flate { zlib_deflate(&out) } else { out }, scrubbed))
}

pub(crate) fn finalize_side_warnings(
    final_bytes: &[u8],
    tokens: &[String],
    stats: &mut SideScrubStats,
) {
    if stats.scrubbed_alt_count > 0 {
        stats.warnings.push(format!(
            "Scrubbed {} accessibility Alt/ActualText metadata entr{} matching redacted text.",
            stats.scrubbed_alt_count,
            if stats.scrubbed_alt_count == 1 {
                "y"
            } else {
                "ies"
            }
        ));
    }
    for token in tokens {
        if token.len() >= 3 && find_subslice(final_bytes, token.as_bytes(), 0).is_some() {
            stats.warnings.push(format!(
                "Residual redacted text \"{token}\" detected in saved PDF bytes."
            ));
        }
    }
}
