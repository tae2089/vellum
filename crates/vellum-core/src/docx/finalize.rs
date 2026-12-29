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

fn is_dark_hex(hex: &str) -> bool {
    let s = hex.trim().trim_start_matches('#');
    if s.len() != 6 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return false;
    }
    let channel = |i: usize| f64::from(u8::from_str_radix(&s[i..i + 2], 16).unwrap_or(255));
    (channel(0) * 0.299 + channel(2) * 0.587 + channel(4) * 0.114) / 255.0 < 0.4
}

fn is_default_auto_color(color: &str) -> bool {
    color.is_empty() || color.eq_ignore_ascii_case("#111827")
}

/// What a paragraph lies on: its own or its cell's fill, else the page.
#[derive(Clone, Copy)]
struct Behind {
    dark: bool,
    /// Only the page makes it dark: a drawing over the page may undo it (#3442).
    page: bool,
}

fn behind(shading: Option<&str>, outer: Behind) -> Behind {
    match shading {
        Some(fill) if !fill.is_empty() => Behind {
            dark: is_dark_hex(fill),
            page: false,
        },
        _ => outer,
    }
}

fn maybe_lighten_style(st: &mut DocxRunStyle, under: Behind) {
    let own = [&st.highlight, &st.shading]
        .into_iter()
        .find_map(|fill| fill.as_deref().filter(|f| !f.is_empty()));
    let dark = own.map_or(under.dark, is_dark_hex);
    if dark && is_default_auto_color(&st.color) {
        st.color = "#ffffff".to_string();
        if own.is_none() && under.page {
            st.page_lit = Some(true);
        }
    }
}

fn apply_para_contrast(p: &mut DocxParagraph, outer: Behind) {
    let under = behind(p.shading.as_deref(), outer);
    for r in &mut p.runs {
        maybe_lighten_style(&mut r.style, under);
    }
    if let Some(st) = &mut p.list_marker_style {
        maybe_lighten_style(st, under);
    } else if p.list_marker.is_some() && under.dark {
        // A number without run properties is drawn plain, at the size of its text.
        let size = p.runs.first().map(|run| run.style.font_size);
        let plain = DocxRunStyle::default();
        let mut st = DocxRunStyle {
            font_family: "sans-serif".to_string(),
            font_size: size.unwrap_or(plain.font_size),
            ..plain
        };
        maybe_lighten_style(&mut st, under);
        p.list_marker_style = Some(st);
    }
}

fn apply_table_contrast(t: &mut DocxTable, outer: Behind) {
    for row in &mut t.rows {
        for cell in row {
            let under = behind(cell.shading.as_deref(), outer);
            for p in &mut cell.paragraphs {
                apply_para_contrast(p, under);
            }
            if let Some(nested) = &mut cell.nested_tables {
                for nt in nested {
                    apply_table_contrast(&mut nt.table, under);
                }
            }
        }
    }
}

/// Joins paragraphs whose mark is hidden or deleted to the next one, which gives the result its
/// properties (#2659, #2828, #3373). Stops at blocks that are not paragraphs, like tables.
pub(crate) fn join_paragraph_marks(paras: Vec<DocxParagraph>) -> Vec<DocxParagraph> {
    let mut out: Vec<DocxParagraph> = Vec::with_capacity(paras.len());
    let mut carry: Vec<crate::docx::types::DocxRun> = Vec::new();
    let mut last = None;
    for mut p in paras {
        if !carry.is_empty() {
            carry.append(&mut p.runs);
            p.runs = std::mem::take(&mut carry);
        }
        if p.hidden_mark == Some(true) || p.deleted_mark == Some(true) {
            carry = std::mem::take(&mut p.runs);
            last = Some(p);
        } else {
            last = None;
            out.push(p);
        }
    }
    // Nothing follows to take what is left.
    out.extend(
        last.filter(|_| !carry.is_empty())
            .map(|p| DocxParagraph { runs: carry, ..p }),
    );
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

    let page = Behind {
        dark: page_background.is_some_and(is_dark_hex),
        page: true,
    };
    for blk in &mut out {
        match blk {
            DocxBlock::Paragraph(p) => apply_para_contrast(p, page),
            DocxBlock::Table(t) => apply_table_contrast(t, page),
            _ => {}
        }
    }
    out
}
