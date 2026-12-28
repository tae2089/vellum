//! Legacy XLSX comments (`comments*.xml`) parser (#3873).

use crate::xlsx::links::try_parse_cell_ref;
use crate::xlsx::types::{XlsxBandStyle, XlsxCell, XlsxSheetModel};
use crate::xlsx::types_extra::XlsxComment;
use crate::xlsx_stream::col_index_to_letters;
use crate::xml_stream::{
    XmlStreamTokenizer, XmlToken, decode_entities_bounded, find_attr, local_name,
};

fn resolve_band_style(sheet: &XlsxSheetModel, row: u32, col: u32) -> Option<XlsxBandStyle> {
    if let Some(rs) = sheet
        .row_styles
        .as_ref()
        .and_then(|m| m.get(&row.to_string()))
    {
        return Some(rs.clone());
    }
    if let Some(cs) = sheet
        .col_styles
        .as_ref()
        .and_then(|m| m.get(&col.to_string()))
    {
        return Some(cs.clone());
    }
    if let Some(ranges) = &sheet.col_style_ranges {
        for r in ranges {
            if col >= r.min_col && col <= r.max_col {
                return Some(r.style.clone());
            }
        }
    }
    None
}

pub fn apply_sheet_comments(sheet: &mut XlsxSheetModel, comments_xml: &str) {
    let Ok(mut tok) = XmlStreamTokenizer::new(comments_xml) else {
        return;
    };
    let mut authors: Vec<String> = Vec::new();
    let mut in_author = false;
    let mut author_buf = String::new();
    let mut cur_ref: Option<String> = None;
    let mut cur_author_id: Option<usize> = None;
    let mut in_text_t = false;
    let mut text_buf = String::new();
    let mut entity_budget = 0usize;

    while let Ok(Some(token)) = tok.next_token() {
        match token {
            XmlToken::StartElement {
                name,
                attrs_raw: attrs,
                self_closing,
            } => match local_name(name) {
                "author" if !self_closing => {
                    in_author = true;
                    author_buf.clear();
                }
                "comment" => {
                    cur_ref = find_attr(attrs, "ref").map(str::to_string);
                    cur_author_id = find_attr(attrs, "authorId").and_then(|s| s.parse().ok());
                    text_buf.clear();
                }
                "t" if cur_ref.is_some() && !self_closing => in_text_t = true,
                _ => {}
            },
            XmlToken::EndElement { name } => match local_name(name) {
                "author" if in_author => {
                    in_author = false;
                    authors.push(author_buf.trim().to_string());
                }
                "t" => in_text_t = false,
                "comment" => {
                    if let Some(r) = cur_ref.take()
                        && let Some((row, col)) = try_parse_cell_ref(&r)
                    {
                        let trimmed = text_buf.trim().to_string();
                        if !trimmed.is_empty() {
                            let author = cur_author_id
                                .and_then(|i| authors.get(i))
                                .filter(|a| !a.is_empty())
                                .cloned();
                            let key = format!("{row}:{col}");
                            let band = resolve_band_style(sheet, row, col);
                            let cell = sheet.cells.entry(key).or_insert_with(|| {
                                let mut c = XlsxCell {
                                    row,
                                    col,
                                    cell_ref: format!("{}{}", col_index_to_letters(col), row + 1),
                                    value: String::new(),
                                    raw_type: "s".to_string(),
                                    ..Default::default()
                                };
                                if let Some(b) = band {
                                    c.fill = b.fill;
                                    c.gradient_fill = b.gradient_fill;
                                    c.pattern_fill = b.pattern_fill;
                                    c.borders = b.borders;
                                }
                                c
                            });
                            cell.comment = Some(XlsxComment {
                                author,
                                text: trimmed,
                            });
                            sheet.rows = sheet.rows.max(row + 1);
                            sheet.cols = sheet.cols.max(col + 1);
                        }
                    }
                    cur_author_id = None;
                }
                _ => {}
            },
            XmlToken::Text(t) => {
                if in_author {
                    let dec = decode_entities_bounded(t, &mut entity_budget)
                        .unwrap_or_else(|_| t.to_string());
                    author_buf.push_str(&dec);
                } else if in_text_t {
                    let dec = decode_entities_bounded(t, &mut entity_budget)
                        .unwrap_or_else(|_| t.to_string());
                    text_buf.push_str(&dec);
                }
            }
            XmlToken::CData(t) => {
                if in_author {
                    author_buf.push_str(t);
                } else if in_text_t {
                    text_buf.push_str(t);
                }
            }
        }
    }
}
