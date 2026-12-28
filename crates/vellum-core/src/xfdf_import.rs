use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::annotation::{Annotation, Color, Rect};
use crate::xfdf::XfdfError;
use crate::xfdf::kind::build_kind;
use crate::xfdf_coords::{
    DEFAULT_PDF_PAGE_HEIGHT, DEFAULT_PDF_PAGE_WIDTH, normalize_annotation_coords, rect_from_points,
};
use crate::xfdf_parse::{
    attr_value, extract_contents_text, is_supported_xfdf_tag, next_xfdf_element, parse_attrs,
    parse_optional_f32, parse_pdf_or_iso_date, parse_point_attr, parse_rect, parse_status,
    parse_vertices,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedXfdfItem {
    pub tag: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XfdfImportReport {
    pub annotations: Vec<Annotation>,
    pub skipped: Vec<SkippedXfdfItem>,
    pub warnings: Vec<SkippedXfdfItem>,
    #[serde(default)]
    pub invalid_date_count: usize,
    #[serde(default)]
    pub dropped_contents_count: usize,
    #[serde(default)]
    pub unsupported_type_counts: BTreeMap<String, usize>,
}

pub(crate) struct ImportContext<'a> {
    page_sizes: &'a [(f32, f32)],
    max_pages: Option<usize>,
    fallback_w: f32,
    fallback_h: f32,
    warnings: Vec<SkippedXfdfItem>,
    invalid_date_count: usize,
    dropped_contents_count: usize,
}

impl ImportContext<'_> {
    pub(crate) fn warn(&mut self, tag: &str, reason: impl Into<String>) {
        self.warnings.push(SkippedXfdfItem {
            tag: tag.to_string(),
            reason: reason.into(),
        });
    }

    pub(crate) fn read_contents(&mut self, tag: &str, body: &str) -> Option<String> {
        let (text, from_rich) = extract_contents_text(body)?;
        if from_rich {
            self.warn(
                tag,
                "converted contents-richtext to plain text (rich formatting dropped)",
            );
        }
        Some(text)
    }

    pub(crate) fn check_dropped_contents(&mut self, tag: &str, body: &str) {
        if let Some(text) = self.read_contents(tag, body)
            && !text.trim().is_empty()
        {
            self.dropped_contents_count += 1;
            self.warn(
                tag,
                format!(
                    "dropped <contents> text on <{tag}> (annotation model does not store markup/shape notes)"
                ),
            );
        }
    }
}

fn resolve_element_rect(
    tag: &str,
    attrs: &[(String, String)],
    body: &str,
) -> Result<Rect, XfdfError> {
    if let Some(rect_raw) = attr_value(attrs, "rect") {
        return parse_rect(rect_raw);
    }
    let vertices = parse_vertices(body)?;
    if let Some(rect) = rect_from_points(&vertices) {
        return Ok(rect);
    }
    if tag == "line"
        && let (Some(s), Some(e)) = (attr_value(attrs, "start"), attr_value(attrs, "end"))
    {
        let p1 = parse_point_attr(Some(s), "start")?;
        let p2 = parse_point_attr(Some(e), "end")?;
        if let Some(rect) = rect_from_points(&[p1, p2]) {
            return Ok(rect);
        }
    }
    Err(XfdfError::Parse(format!(
        "<{tag}> missing 'rect' attribute"
    )))
}

fn parse_created_at(
    tag: &str,
    attrs: &[(String, String)],
    ctx: &mut ImportContext<'_>,
) -> Option<String> {
    let raw_creation = attr_value(attrs, "creationdate").filter(|s| !s.trim().is_empty());
    let raw_date = attr_value(attrs, "date").filter(|s| !s.trim().is_empty());
    if raw_creation.is_none() && raw_date.is_none() {
        return None;
    }
    if let Some(raw) = raw_creation
        && let Some(parsed) = parse_pdf_or_iso_date(raw)
    {
        return Some(parsed);
    }
    if let Some(raw) = raw_date
        && let Some(parsed) = parse_pdf_or_iso_date(raw)
    {
        return Some(parsed);
    }
    let bad = raw_creation.or(raw_date).unwrap_or_default();
    ctx.invalid_date_count += 1;
    ctx.warn(tag, format!("cleared invalid date '{bad}'"));
    None
}

enum ElementOutcome {
    Parsed(Annotation),
    Skipped(SkippedXfdfItem),
}

fn parse_annotation_element(
    tag: &str,
    attr_str: &str,
    body: &str,
    ctx: &mut ImportContext<'_>,
) -> Result<ElementOutcome, XfdfError> {
    let attrs = parse_attrs(attr_str)?;
    let page_raw = attr_value(&attrs, "page")
        .ok_or_else(|| XfdfError::Parse(format!("<{tag}> missing 'page' attribute")))?;
    let page_index = page_raw
        .parse::<u32>()
        .map_err(|_| XfdfError::Parse(format!("invalid page index '{page_raw}'")))?;
    if let Some(max_pages) = ctx.max_pages
        && page_index as usize >= max_pages
    {
        return Ok(ElementOutcome::Skipped(SkippedXfdfItem {
            tag: tag.to_string(),
            reason: format!(
                "page index {page_index} is out of range (document has {max_pages} pages)"
            ),
        }));
    }
    let rect = resolve_element_rect(tag, &attrs, body)?;
    let opacity = parse_optional_f32(&attrs, "opacity", 1.0)?;
    let default_color = Color {
        r: 255,
        g: 235,
        b: 59,
        a: 255,
    };
    let attr_color =
        attr_value(&attrs, "color").and_then(|hex| Color::from_hex_and_opacity(hex, opacity));
    let id = attr_value(&attrs, "name")
        .filter(|s| !s.is_empty())
        .map_or_else(|| Uuid::new_v4().to_string(), ToString::to_string);
    let author = attr_value(&attrs, "title").map(ToString::to_string);
    let created_at = parse_created_at(tag, &attrs, ctx);
    let in_reply_to = attr_value(&attrs, "inreplyto")
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let status = attr_value(&attrs, "state").and_then(parse_status);
    let (kind, style_color) = build_kind(tag, &attrs, body, ctx)?;
    let color = style_color.or(attr_color).unwrap_or(default_color);
    let (pw, ph) = ctx
        .page_sizes
        .get(page_index as usize)
        .copied()
        .unwrap_or((ctx.fallback_w, ctx.fallback_h));
    // Text-bearing kinds keep their text in `kind`; shapes carry it beside it.
    let contents = matches!(tag, "square" | "line" | "polyline" | "polygon")
        .then(|| ctx.read_contents(tag, body))
        .flatten()
        .filter(|text| !text.is_empty());
    let mut annot = Annotation {
        id,
        page_index,
        rect,
        color,
        author,
        created_at,
        in_reply_to,
        status,
        contents,
        kind,
    };
    normalize_annotation_coords(&mut annot, pw, ph);
    Ok(ElementOutcome::Parsed(annot))
}

/// Imports annotations from an ISO/PDFTron-style XFDF XML document.
pub fn import_xfdf(xml: &str) -> Result<Vec<Annotation>, XfdfError> {
    import_xfdf_with_report(xml).map(|report| report.annotations)
}

/// Imports annotations and reports any unsupported elements that were skipped.
pub fn import_xfdf_with_report(xml: &str) -> Result<XfdfImportReport, XfdfError> {
    import_xfdf_inner(
        xml,
        &[],
        None,
        DEFAULT_PDF_PAGE_WIDTH,
        DEFAULT_PDF_PAGE_HEIGHT,
    )
}

/// Imports annotations using explicit PDF page dimensions for coordinate normalization.
pub fn import_xfdf_with_page_size(
    xml: &str,
    page_width: f32,
    page_height: f32,
) -> Result<XfdfImportReport, XfdfError> {
    import_xfdf_inner(xml, &[], None, page_width, page_height)
}

/// Imports annotations using per-page PDF dimensions `(width, height)` in points (#516).
pub fn import_xfdf_with_page_sizes(
    xml: &str,
    page_sizes: &[(f32, f32)],
) -> Result<XfdfImportReport, XfdfError> {
    let max_pages = (!page_sizes.is_empty()).then_some(page_sizes.len());
    import_xfdf_inner(
        xml,
        page_sizes,
        max_pages,
        DEFAULT_PDF_PAGE_WIDTH,
        DEFAULT_PDF_PAGE_HEIGHT,
    )
}

/// Imports annotations with per-page sizes and an optional explicit document page count limit.
pub fn import_xfdf_with_page_sizes_and_count(
    xml: &str,
    page_sizes: &[(f32, f32)],
    max_pages: Option<usize>,
) -> Result<XfdfImportReport, XfdfError> {
    let effective_max = max_pages.or_else(|| (!page_sizes.is_empty()).then_some(page_sizes.len()));
    import_xfdf_inner(
        xml,
        page_sizes,
        effective_max,
        DEFAULT_PDF_PAGE_WIDTH,
        DEFAULT_PDF_PAGE_HEIGHT,
    )
}

fn empty_report() -> XfdfImportReport {
    XfdfImportReport {
        annotations: Vec::new(),
        skipped: Vec::new(),
        warnings: Vec::new(),
        invalid_date_count: 0,
        dropped_contents_count: 0,
        unsupported_type_counts: BTreeMap::new(),
    }
}

fn import_xfdf_inner(
    xml: &str,
    page_sizes: &[(f32, f32)],
    max_pages: Option<usize>,
    fallback_w: f32,
    fallback_h: f32,
) -> Result<XfdfImportReport, XfdfError> {
    if !xml.contains("<xfdf") || !xml.contains("</xfdf>") {
        return Err(XfdfError::Parse("missing <xfdf> root element".to_string()));
    }
    let Some(annots_pos) = xml.find("<annots") else {
        return Err(XfdfError::Parse("missing <annots> element".to_string()));
    };
    let after_open = &xml[annots_pos + "<annots".len()..];
    let Some(gt) = after_open.find('>') else {
        return Err(XfdfError::Parse(
            "unterminated <annots> start tag".to_string(),
        ));
    };
    if after_open[..gt].trim_end().ends_with('/') {
        return Ok(empty_report());
    }
    let inner_start = &after_open[gt + 1..];
    let Some(close_pos) = inner_start.find("</annots>") else {
        return Err(XfdfError::Parse(
            "missing </annots> closing tag".to_string(),
        ));
    };
    let mut rest = inner_start[..close_pos].trim();
    let mut annotations = Vec::new();
    let mut skipped = Vec::new();
    let mut unsupported_type_counts = BTreeMap::new();
    let mut ctx = ImportContext {
        page_sizes,
        max_pages,
        fallback_w,
        fallback_h,
        warnings: Vec::new(),
        invalid_date_count: 0,
        dropped_contents_count: 0,
    };
    while let Some((tag, clean_attrs, body, next_rest)) = next_xfdf_element(rest)? {
        if is_supported_xfdf_tag(tag) {
            match parse_annotation_element(tag, clean_attrs, body, &mut ctx) {
                Ok(ElementOutcome::Parsed(annot)) => annotations.push(annot),
                Ok(ElementOutcome::Skipped(item)) => skipped.push(item),
                Err(err) => skipped.push(SkippedXfdfItem {
                    tag: tag.to_string(),
                    reason: err.to_string(),
                }),
            }
        } else {
            *unsupported_type_counts.entry(tag.to_string()).or_insert(0) += 1;
            skipped.push(SkippedXfdfItem {
                tag: tag.to_string(),
                reason: format!("unsupported annotation tag <{tag}>"),
            });
        }
        rest = next_rest;
    }
    Ok(XfdfImportReport {
        annotations,
        skipped,
        warnings: ctx.warnings,
        invalid_date_count: ctx.invalid_date_count,
        dropped_contents_count: ctx.dropped_contents_count,
        unsupported_type_counts,
    })
}
