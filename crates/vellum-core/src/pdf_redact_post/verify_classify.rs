//! PDF object location classification (`body` vs non-body metadata/structure/annotations) (#3957).

use std::collections::{BTreeMap, BTreeSet};

use crate::pdf_type3_redact::pdf_parse::parse_ref_num;
use crate::zlib_inflate::zlib_inflate;

use super::dict_scan::{
    dict_value_slice, get_dict_entry_value, scan_dict_spans, scan_pdf_references,
};
use super::unpack::read_trailer_refs_from_bytes;

const MAX_VERIFY_INFLATE_BYTES: usize = 16 * 1024 * 1024;

fn decode_ascii_hex(data: &[u8]) -> Option<Vec<u8>> {
    let mut hex = Vec::new();
    for &b in data {
        if b == b'>' {
            break;
        }
        if b.is_ascii_whitespace() {
            continue;
        }
        if !b.is_ascii_hexdigit() {
            return None;
        }
        hex.push(b);
    }
    if !hex.len().is_multiple_of(2) {
        hex.push(b'0');
    }
    let mut out = Vec::with_capacity(hex.len() / 2);
    for &[hi, lo] in hex.as_chunks::<2>().0 {
        let pair = [hi, lo];
        let s = std::str::from_utf8(&pair).ok()?;
        out.push(u8::from_str_radix(s, 16).ok()?);
    }
    Some(out)
}

fn parse_filter_list(dict: &str) -> Vec<String> {
    let Some(val) = get_dict_entry_value(dict, "/Filter") else {
        return Vec::new();
    };
    if val.starts_with('[') {
        val[1..val.len().saturating_sub(1)]
            .split('/')
            .skip(1)
            .map(|p| {
                let name: String = p
                    .chars()
                    .take_while(|c| !c.is_whitespace() && !matches!(c, '[' | ']' | '<' | '>' | '%'))
                    .collect();
                format!("/{name}")
            })
            .collect()
    } else if val.starts_with('/') {
        vec![val]
    } else {
        Vec::new()
    }
}

fn has_unsupported_predictor(dict: &str) -> bool {
    get_dict_entry_value(dict, "/DecodeParms")
        .and_then(|dp| get_dict_entry_value(&dp, "/Predictor"))
        .and_then(|v| v.parse::<u32>().ok())
        .is_some_and(|p| p > 1)
}

pub(crate) fn decode_stream_payload(raw: &[u8], dict: &str) -> Result<Vec<u8>, String> {
    let mut current = raw.to_vec();
    for filter in parse_filter_list(dict) {
        match filter.as_str() {
            "/ASCIIHexDecode" | "/AHx" => {
                current = decode_ascii_hex(&current)
                    .ok_or_else(|| "Failed to decode /ASCIIHexDecode stream.".to_string())?;
            }
            "/FlateDecode" | "/Fl" => {
                if has_unsupported_predictor(dict) {
                    return Err(
                        "Stream uses /FlateDecode with non-trivial /Predictor; could not inspect."
                            .to_string(),
                    );
                }
                current = zlib_inflate(&current, MAX_VERIFY_INFLATE_BYTES)
                    .map_err(|_| "Failed to decompress /FlateDecode stream.".to_string())?;
            }
            other => return Err(format!("Unsupported stream filter {other}.")),
        }
    }
    Ok(current)
}

const ANNOT_SUBTYPES: &[&str] = &[
    "/Link",
    "/Text",
    "/FreeText",
    "/Widget",
    "/Popup",
    "/Highlight",
    "/Underline",
    "/Squiggly",
    "/StrikeOut",
    "/Stamp",
    "/Caret",
    "/Ink",
    "/Square",
    "/Circle",
    "/Line",
    "/Polygon",
    "/PolyLine",
    "/FileAttachment",
    "/Sound",
    "/Movie",
    "/Screen",
    "/Watermark",
    "/3D",
    "/Redact",
];

fn collect_graph_seeds(
    seeds: Vec<u32>,
    dicts: &BTreeMap<u32, String>,
    keys: &[&str],
) -> BTreeSet<u32> {
    let mut out = BTreeSet::new();
    let mut queue: Vec<u32> = seeds.into_iter().filter(|&id| id > 0).collect();
    while let Some(id) = queue.pop() {
        if !out.insert(id) {
            continue;
        }
        let Some(dict) = dicts.get(&id) else {
            continue;
        };
        for span in scan_dict_spans(dict) {
            if keys.contains(&span.decoded_key.as_str()) {
                for next in scan_pdf_references(&dict_value_slice(dict, &span)) {
                    if !out.contains(&next) {
                        queue.push(next);
                    }
                }
            }
        }
    }
    out
}

fn collect_inline_or_ref_seeds(dict: &str, key: &str, walk_keys: &[&str]) -> Vec<u32> {
    let Some(val) = get_dict_entry_value(dict, key) else {
        return Vec::new();
    };
    if let Some(id) = parse_ref_num(&val) {
        return vec![id];
    }
    let mut seeds = Vec::new();
    for span in scan_dict_spans(&val) {
        if walk_keys.contains(&span.decoded_key.as_str()) {
            seeds.extend(scan_pdf_references(&dict_value_slice(&val, &span)));
        }
    }
    seeds
}

fn assign_page_annots(locs: &mut BTreeMap<u32, &'static str>, dicts: &BTreeMap<u32, String>) {
    let mut seeds = Vec::new();
    for dict in dicts.values() {
        if get_dict_entry_value(dict, "/Type").as_deref() == Some("/Page")
            && let Some(annots) = get_dict_entry_value(dict, "/Annots")
        {
            seeds.extend(scan_pdf_references(&annots));
        }
    }
    for id in collect_graph_seeds(
        seeds,
        dicts,
        &[
            "/Popup", "/IRT", "/AP", "/N", "/R", "/D", "/A", "/AA", "/FS", "/EF",
        ],
    ) {
        locs.entry(id).or_insert("annotations (/Annots)");
    }
}

pub(crate) fn build_location_map(
    pdf_bytes: &[u8],
    dicts: &BTreeMap<u32, String>,
) -> BTreeMap<u32, &'static str> {
    let (mut root, mut info, _) = read_trailer_refs_from_bytes(pdf_bytes);
    for dict in dicts.values() {
        if get_dict_entry_value(dict, "/Type").as_deref() == Some("/XRef") {
            if root == 0
                && let Some(r) = get_dict_entry_value(dict, "/Root").and_then(|v| parse_ref_num(&v))
            {
                root = r;
            }
            if info == 0
                && let Some(inf) =
                    get_dict_entry_value(dict, "/Info").and_then(|v| parse_ref_num(&v))
            {
                info = inf;
            }
        }
    }
    let catalog = dicts.get(&root).map_or("", String::as_str);
    let mut locs = BTreeMap::new();
    if info > 0 {
        locs.insert(info, "document /Info");
    }
    if let Some(m) = get_dict_entry_value(catalog, "/Metadata").and_then(|v| parse_ref_num(&v))
        && m > 0
    {
        locs.insert(m, "XMP /Metadata");
    }
    let graphs: &[(&str, &[&str], &'static str)] = &[
        (
            "/Outlines",
            &["/First", "/Last", "/Next", "/Prev", "/Kids", "/A"],
            "bookmarks (/Outlines)",
        ),
        (
            "/StructTreeRoot",
            &["/K", "/ParentTree", "/Kids", "/Nums"],
            "structure tree (/StructTreeRoot)",
        ),
        (
            "/AcroForm",
            &["/Fields", "/Kids", "/AP", "/V", "/DV", "/A", "/AA"],
            "form fields (/AcroForm)",
        ),
        (
            "/Names",
            &[
                "/EmbeddedFiles",
                "/Names",
                "/Kids",
                "/EF",
                "/F",
                "/UF",
                "/DOS",
                "/Mac",
                "/Unix",
            ],
            "embedded files (/Names)",
        ),
        (
            "/AF",
            &["/EF", "/F", "/UF", "/DOS", "/Mac", "/Unix"],
            "embedded files (/Names)",
        ),
    ];
    for &(key, walk_keys, label) in graphs {
        let seeds = collect_inline_or_ref_seeds(catalog, key, walk_keys);
        for id in collect_graph_seeds(seeds, dicts, walk_keys) {
            locs.insert(id, label);
        }
    }
    assign_page_annots(&mut locs, dicts);
    for (&id, dict) in dicts {
        if locs.contains_key(&id) {
            continue;
        }
        let typ = get_dict_entry_value(dict, "/Type");
        let sub = get_dict_entry_value(dict, "/Subtype");
        let fallback = match typ.as_deref() {
            Some("/Metadata") if sub.as_deref() == Some("/XML") => Some("XMP /Metadata"),
            Some("/StructTreeRoot" | "/StructElem" | "/OBJR" | "/ParentTree") => {
                Some("structure tree (/StructTreeRoot)")
            }
            Some("/Annot") => Some("annotations (/Annots)"),
            Some("/Filespec" | "/EmbeddedFile") => Some("embedded files (/Names)"),
            _ if sub.as_deref().is_some_and(|s| ANNOT_SUBTYPES.contains(&s)) => {
                Some("annotations (/Annots)")
            }
            _ if get_dict_entry_value(dict, "/Title").is_some()
                && ["/Parent", "/Next", "/Prev", "/Dest"]
                    .iter()
                    .any(|k| get_dict_entry_value(dict, k).is_some()) =>
            {
                Some("bookmarks (/Outlines)")
            }
            _ => None,
        };
        if let Some(label) = fallback {
            locs.insert(id, label);
        }
    }
    locs
}
