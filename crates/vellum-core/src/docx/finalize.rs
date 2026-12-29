//! Post-parse DOCX block finalization: hidden/deleted paragraph-mark joining (#2659, #2828, #3373, #3713)
//! and automatic contrast on dark page/paragraph/cell fills (#3442).

use crate::docx::types::{DocxBlock, DocxParagraph, DocxRunStyle, DocxTable};

pub(crate) fn direct_body_blocks(xml: &str) -> Vec<(&'static str, &str)> {
    let mut out = Vec::new();
    let mut cursor = 0usize;
    while cursor < xml.len() {
        let Some(rel) = xml[cursor..].find('<') else {
            break;
        };
        let start = cursor + rel;
        if xml[start..].starts_with("</") || xml[start..].starts_with("<?") {
            cursor = xml[start..].find('>').map_or(xml.len(), |g| start + g + 1);
            continue;
        }
        if xml[start..].starts_with("<!--") {
            cursor = xml[start..]
                .find("-->")
                .map_or(xml.len(), |g| start + g + 3);
            continue;
        }
        let Some(gt) = xml[start..].find('>') else {
            break;
        };
        let head = &xml[start + 1..start + gt];
        let full_name = head
            .split(|c: char| c.is_ascii_whitespace() || c == '/')
            .next()
            .unwrap_or("");
        let local = full_name.rsplit(':').next().unwrap_or(full_name);
        if head.ends_with('/') {
            match local {
                "p" | "sectPr" | "bookmarkStart" | "altChunk" => {
                    let kind = match local {
                        "p" => "p",
                        "sectPr" => "sectPr",
                        "bookmarkStart" => "bookmarkStart",
                        _ => "altChunk",
                    };
                    out.push((kind, &xml[start..=start + gt]));
                }
                _ => {}
            }
            cursor = start + gt + 1;
            continue;
        }
        let open_pat = format!("<{full_name}");
        let close_pat = format!("</{full_name}>");
        let mut depth = 1usize;
        let mut scan = start + gt + 1;
        let mut end = xml.len();
        while depth > 0 && scan < xml.len() {
            let next_open = xml[scan..].find(&open_pat).map(|i| scan + i);
            let next_close = xml[scan..].find(&close_pat).map(|i| scan + i);
            match (next_open, next_close) {
                (Some(o), Some(c)) if o < c => {
                    let after = xml.as_bytes().get(o + open_pat.len()).copied();
                    if matches!(after, Some(b' ' | b'\t' | b'\r' | b'\n' | b'>' | b'/')) {
                        let o_gt = xml[o..].find('>').map_or(xml.len(), |g| o + g);
                        if !xml[o..o_gt].ends_with('/') {
                            depth += 1;
                        }
                        scan = o_gt + 1;
                    } else {
                        scan = o + open_pat.len();
                    }
                }
                (_, Some(c)) => {
                    depth -= 1;
                    if depth == 0 {
                        end = c + close_pat.len();
                        break;
                    }
                    scan = c + close_pat.len();
                }
                _ => break,
            }
        }
        let kind = match local {
            "p" => Some("p"),
            "tbl" => Some("tbl"),
            "sectPr" => Some("sectPr"),
            "bookmarkStart" => Some("bookmarkStart"),
            "altChunk" => Some("altChunk"),
            _ => None,
        };
        if let Some(k) = kind {
            out.push((k, &xml[start..end]));
        }
        cursor = end;
    }
    out
}

pub(crate) fn split_para_page_breaks(mut p: DocxParagraph, blocks: &mut Vec<DocxBlock>) {
    let all_runs = std::mem::take(&mut p.runs);
    let mut cur_runs = Vec::new();
    let mut emitted_any = false;
    for r in all_runs {
        if r.text == crate::docx::para_runs::PAGE_BREAK_SENTINEL {
            if !cur_runs.is_empty() {
                let mut part = p.clone();
                part.runs = std::mem::take(&mut cur_runs);
                if emitted_any {
                    part.list_marker = None;
                    part.list_marker_style = None;
                    part.list_marker_image = None;
                }
                blocks.push(DocxBlock::Paragraph(part));
                emitted_any = true;
            }
            blocks.push(DocxBlock::PageBreak(crate::docx::types::DocxPageBreak {
                kind: "pageBreak",
            }));
        } else {
            cur_runs.push(r);
        }
    }
    if !cur_runs.is_empty() || (!emitted_any && p.list_marker.is_some()) {
        let mut part = p;
        part.runs = cur_runs;
        if emitted_any {
            part.list_marker = None;
            part.list_marker_style = None;
            part.list_marker_image = None;
        }
        blocks.push(DocxBlock::Paragraph(part));
    }
}

fn is_dark_hex(hex: &str) -> bool {
    let s = hex.trim().trim_start_matches('#');
    if s.len() != 6 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return false;
    }
    let r = u8::from_str_radix(&s[0..2], 16).unwrap_or(255);
    let g = u8::from_str_radix(&s[2..4], 16).unwrap_or(255);
    let b = u8::from_str_radix(&s[4..6], 16).unwrap_or(255);
    let lum = 0.2126 * f64::from(r) + 0.7152 * f64::from(g) + 0.0722 * f64::from(b);
    lum < 96.0
}

fn is_default_auto_color(color: &str) -> bool {
    color.is_empty() || color.eq_ignore_ascii_case("#111827")
}

fn maybe_lighten_style(st: &mut DocxRunStyle, bg_dark: bool) {
    let effective_dark = if let Some(hl) = &st.highlight
        && !hl.is_empty()
    {
        is_dark_hex(hl)
    } else if let Some(sh) = &st.shading
        && !sh.is_empty()
    {
        is_dark_hex(sh)
    } else {
        bg_dark
    };
    if effective_dark && is_default_auto_color(&st.color) {
        st.color = "#ffffff".to_string();
        st.page_lit = Some(true);
    }
}

fn apply_para_contrast(p: &mut DocxParagraph, inherited_dark: bool) {
    let para_dark = match p.shading.as_deref() {
        Some(s) if !s.is_empty() => is_dark_hex(s),
        _ => inherited_dark,
    };
    for r in &mut p.runs {
        maybe_lighten_style(&mut r.style, para_dark);
    }
    if p.list_marker.is_some() && para_dark {
        let mut st = p.list_marker_style.clone().unwrap_or_default();
        if is_default_auto_color(&st.color) {
            st.color = "#ffffff".to_string();
            st.page_lit = Some(true);
        }
        p.list_marker_style = Some(st);
    } else if let Some(st) = &mut p.list_marker_style {
        maybe_lighten_style(st, para_dark);
    }
}

fn apply_table_contrast(t: &mut DocxTable, inherited_dark: bool) {
    for row in &mut t.rows {
        for cell in row {
            let cell_dark = match cell.shading.as_deref() {
                Some(s) if !s.is_empty() => is_dark_hex(s),
                _ => inherited_dark,
            };
            for p in &mut cell.paragraphs {
                apply_para_contrast(p, cell_dark);
            }
            if let Some(nested) = &mut cell.nested_tables {
                for nt in nested {
                    apply_table_contrast(&mut nt.table, cell_dark);
                }
            }
        }
    }
}

/// Joins consecutive paragraphs whose mark carries `vanish` or `del` (#2659, #2828, #3373).
/// Stops joining at non-paragraph boundaries (e.g. tables).
pub(crate) fn join_paragraph_marks(mut paras: Vec<DocxParagraph>) -> Vec<DocxParagraph> {
    let mut out: Vec<DocxParagraph> = Vec::with_capacity(paras.len());
    let mut carry: Option<DocxParagraph> = None;
    for mut p in paras.drain(..) {
        let is_deleted_empty = p.deleted_mark == Some(true)
            && p.runs
                .iter()
                .all(|r| r.text.is_empty() && r.style.inline.is_none());
        let is_hidden_empty = p.hidden_mark == Some(true)
            && p.runs
                .iter()
                .all(|r| r.text.is_empty() && r.style.inline.is_none());
        if is_deleted_empty || is_hidden_empty {
            if let Some(ref mut prev) = carry {
                if prev.list_marker.is_none() {
                    prev.list_marker = p.list_marker.take();
                    prev.list_marker_style = p.list_marker_style.take();
                    prev.list_marker_image = p.list_marker_image.take();
                }
            } else if p.list_marker.is_some() {
                carry = Some(p);
            }
            continue;
        }
        if let Some(mut prev) = carry.take() {
            prev.runs.append(&mut p.runs);
            if prev.list_marker.is_none() {
                prev.list_marker = p.list_marker.take();
                prev.list_marker_style = p.list_marker_style.take();
                prev.list_marker_image = p.list_marker_image.take();
            }
            prev.hidden_mark = p.hidden_mark;
            prev.deleted_mark = p.deleted_mark;
            p = prev;
        }
        if p.hidden_mark == Some(true) || p.deleted_mark == Some(true) {
            carry = Some(p);
        } else {
            out.push(p);
        }
    }
    if let Some(last) = carry
        && (!last.runs.is_empty() || last.list_marker.is_some())
    {
        out.push(last);
    }
    out
}

/// Applies paragraph-mark joining across body blocks, flushing at non-paragraph boundaries.
pub(crate) fn finalize_docx_blocks(
    blocks: Vec<DocxBlock>,
    page_background: Option<&str>,
) -> Vec<DocxBlock> {
    let mut out = Vec::with_capacity(blocks.len());
    let mut pending: Vec<DocxParagraph> = Vec::new();
    let flush = |pending: &mut Vec<DocxParagraph>, out: &mut Vec<DocxBlock>| {
        if !pending.is_empty() {
            let drained = std::mem::take(pending);
            for p in join_paragraph_marks(drained) {
                out.push(DocxBlock::Paragraph(p));
            }
        }
    };
    for blk in blocks {
        match blk {
            DocxBlock::Paragraph(p) => pending.push(p),
            other => {
                flush(&mut pending, &mut out);
                out.push(other);
            }
        }
    }
    flush(&mut pending, &mut out);

    let page_dark = page_background.is_some_and(is_dark_hex);
    for blk in &mut out {
        match blk {
            DocxBlock::Paragraph(p) => apply_para_contrast(p, page_dark),
            DocxBlock::Table(t) => apply_table_contrast(t, page_dark),
            _ => {}
        }
    }
    out
}
