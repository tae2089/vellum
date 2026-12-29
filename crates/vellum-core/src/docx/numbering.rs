//! DOCX `word/numbering.xml` multi-level numbering & bullet resolver (#3890).

use std::collections::HashMap;

use crate::docx::styles::w_attr;
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;

#[derive(Debug, Clone)]
pub struct NumberingLevel {
    pub start: usize,
    pub fmt: String,
    pub lvl_text: String,
}

#[derive(Debug, Default)]
pub struct DocxNumbering {
    abstract_nums: HashMap<String, HashMap<usize, NumberingLevel>>,
    nums: HashMap<String, String>,
    counters: HashMap<(String, usize), usize>,
}

#[must_use]
pub fn parse_numbering_xml(xml: &str) -> DocxNumbering {
    let mut out = DocxNumbering::default();
    for abs in find_tag_blocks(xml, "abstractNum") {
        let (attrs, body) = split_block(abs);
        let Some(abs_id) = w_attr(attrs, "abstractNumId") else {
            continue;
        };
        let mut levels = HashMap::new();
        for lvl in find_tag_blocks(body, "lvl") {
            let (la, lb) = split_block(lvl);
            let ilvl = w_attr(la, "ilvl")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(0);
            let start = find_tag_blocks(lb, "start")
                .into_iter()
                .next()
                .and_then(|b| w_attr(split_block(b).0, "val")?.parse::<usize>().ok())
                .unwrap_or(1);
            let fmt = find_tag_blocks(lb, "numFmt")
                .into_iter()
                .next()
                .and_then(|b| w_attr(split_block(b).0, "val"))
                .unwrap_or("decimal")
                .to_string();
            let lvl_text = find_tag_blocks(lb, "lvlText")
                .into_iter()
                .next()
                .and_then(|b| w_attr(split_block(b).0, "val"))
                .unwrap_or(if fmt == "bullet" { "•" } else { "%1." })
                .to_string();
            levels.insert(
                ilvl,
                NumberingLevel {
                    start,
                    fmt,
                    lvl_text,
                },
            );
        }
        out.abstract_nums.insert(abs_id.to_string(), levels);
    }
    for num in find_tag_blocks(xml, "num") {
        let (attrs, body) = split_block(num);
        let Some(num_id) = w_attr(attrs, "numId") else {
            continue;
        };
        if let Some(abs_ref) = find_tag_blocks(body, "abstractNumId").into_iter().next()
            && let Some(abs_id) = w_attr(split_block(abs_ref).0, "val")
        {
            out.nums.insert(num_id.to_string(), abs_id.to_string());
        }
    }
    out
}

fn format_num(fmt: &str, n: usize) -> String {
    match fmt {
        "bullet" => "•".to_string(),
        "lowerLetter" | "upperLetter" => {
            let mut x = n;
            let mut chars = Vec::new();
            while x > 0 {
                x -= 1;
                let ch = char::from(b'a' + u8::try_from(x % 26).unwrap_or(0));
                chars.push(if fmt == "upperLetter" {
                    ch.to_ascii_uppercase()
                } else {
                    ch
                });
                x /= 26;
            }
            chars.into_iter().rev().collect()
        }
        "lowerRoman" | "upperRoman" => {
            let pairs: &[(usize, &str)] = &[
                (1000, "m"),
                (900, "cm"),
                (500, "d"),
                (400, "cd"),
                (100, "c"),
                (90, "xc"),
                (50, "l"),
                (40, "xl"),
                (10, "x"),
                (9, "ix"),
                (5, "v"),
                (4, "iv"),
                (1, "i"),
            ];
            let mut rem = n;
            let mut s = String::new();
            for &(v, sym) in pairs {
                while rem >= v {
                    s.push_str(sym);
                    rem -= v;
                }
            }
            if fmt == "upperRoman" {
                s.to_ascii_uppercase()
            } else {
                s
            }
        }
        _ => n.to_string(),
    }
}

impl DocxNumbering {
    pub fn next_marker(&mut self, num_id: &str, ilvl: usize) -> Option<(String, f64)> {
        let abs_id = self.nums.get(num_id)?;
        let level_def = self.abstract_nums.get(abs_id)?.get(&ilvl)?;
        let key = (num_id.to_string(), ilvl);
        let entry = self
            .counters
            .entry(key)
            .or_insert(level_def.start.saturating_sub(1));
        *entry += 1;
        let current = *entry;
        // Reset deeper levels when an outer level increments.
        self.counters
            .retain(|(nid, level), _| nid != num_id || *level <= ilvl);
        let indent_pt = if ilvl > 0 {
            f64::from(u32::try_from(ilvl).unwrap_or(0)) * 18.0
        } else {
            0.0
        };
        if level_def.fmt == "bullet" {
            let marker = if level_def.lvl_text.is_empty() {
                "•".to_string()
            } else {
                level_def.lvl_text.clone()
            };
            return Some((marker, indent_pt));
        }
        let needle = format!("%{}", ilvl + 1);
        let text = level_def
            .lvl_text
            .replace(&needle, &format_num(&level_def.fmt, current));
        Some((text, indent_pt))
    }
}

#[cfg(test)]
mod tests {
    use super::parse_numbering_xml;

    #[test]
    fn omitted_bullet_lvl_text_defaults_to_bullet_glyph() {
        let xml = r#"<w:numbering>
            <w:abstractNum w:abstractNumId="1"><w:lvl><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
            <w:num w:numId="10"><w:abstractNumId w:val="1"/></w:num>
        </w:numbering>"#;
        let mut num = parse_numbering_xml(xml);
        assert_eq!(num.next_marker("10", 0), Some(("•".to_string(), 0.0)));
    }
}
