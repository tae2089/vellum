//! DOCX footnote/endnote sequential label resolution (#1218, #2434) and header VML watermark (#1703).

use std::collections::HashMap;

use crate::docx::numbering_fmt::format_num_value;
use crate::docx::run_effects::DocxWatermark;
use crate::docx::types::{DocxBlock, DocxFootnote, DocxParagraph, DocxRun, DocxTable};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::find_attr;

struct NoteCounter<'a> {
    notes: &'a mut [DocxFootnote],
    assigned: HashMap<String, String>,
    next_num: usize,
}

impl NoteCounter<'_> {
    fn apply(&mut self, id: &str, run: &mut DocxRun, next_text: Option<&str>, fmt: Option<&str>) {
        if let Some(existing) = self.assigned.get(id) {
            run.text.clone_from(existing);
            return;
        }
        if run.text.is_empty() {
            // `customMarkFollows`: take leading non-whitespace token from following run as mark.
            let mark = next_text
                .and_then(|t| t.trim_start().chars().next())
                .map_or_else(String::new, |c| c.to_string());
            if let Some(note) = self.notes.iter_mut().find(|n| n.id == id)
                && !mark.is_empty()
            {
                note.label = Some(mark.clone());
            }
            self.assigned.insert(id.to_string(), String::new());
            return;
        }
        let n = self.next_num;
        self.next_num += 1;
        let mut warnings = Vec::new();
        let raw = format_num_value(n, fmt.unwrap_or("decimal"), &mut warnings);
        let label = format!("[{raw}]");
        if let Some(note) = self.notes.iter_mut().find(|n| n.id == id)
            && label != format!("[{id}]")
        {
            note.label = Some(label.clone());
        }
        run.text.clone_from(&label);
        self.assigned.insert(id.to_string(), label);
    }
}

fn label_para(
    p: &mut DocxParagraph,
    foot: Option<&mut NoteCounter<'_>>,
    end: Option<&mut NoteCounter<'_>>,
    fn_fmt: Option<&str>,
    en_fmt: Option<&str>,
) {
    let mut foot = foot;
    let mut end = end;
    let len = p.runs.len();
    for i in 0..len {
        let next_txt = (i + 1 < len).then(|| p.runs[i + 1].text.clone());
        if let Some(fid) = p.runs[i].footnote_ref_id.clone()
            && let Some(fc) = foot.as_deref_mut()
        {
            fc.apply(&fid, &mut p.runs[i], next_txt.as_deref(), fn_fmt);
        }
        if let Some(eid) = p.runs[i].endnote_ref_id.clone()
            && let Some(ec) = end.as_deref_mut()
        {
            ec.apply(&eid, &mut p.runs[i], next_txt.as_deref(), en_fmt);
        }
    }
}

fn label_table(
    t: &mut DocxTable,
    mut foot: Option<&mut NoteCounter<'_>>,
    mut end: Option<&mut NoteCounter<'_>>,
    fn_fmt: Option<&str>,
    en_fmt: Option<&str>,
) {
    for row in &mut t.rows {
        for cell in row {
            for p in &mut cell.paragraphs {
                label_para(p, foot.as_deref_mut(), end.as_deref_mut(), fn_fmt, en_fmt);
            }
            if let Some(nested) = &mut cell.nested_tables {
                for nt in nested {
                    label_table(
                        &mut nt.table,
                        foot.as_deref_mut(),
                        end.as_deref_mut(),
                        fn_fmt,
                        en_fmt,
                    );
                }
            }
        }
    }
}

pub(crate) fn resolve_note_labels(
    blocks: &mut [DocxBlock],
    footnotes: Option<&mut Vec<DocxFootnote>>,
    endnotes: Option<&mut Vec<DocxFootnote>>,
    fn_fmt: Option<&str>,
    en_fmt: Option<&str>,
) {
    let mut f_ctr = footnotes.map(|v| NoteCounter {
        notes: v.as_mut_slice(),
        assigned: HashMap::new(),
        next_num: 1,
    });
    let mut e_ctr = endnotes.map(|v| NoteCounter {
        notes: v.as_mut_slice(),
        assigned: HashMap::new(),
        next_num: 1,
    });
    for blk in blocks {
        match blk {
            DocxBlock::Paragraph(p) => {
                label_para(p, f_ctr.as_mut(), e_ctr.as_mut(), fn_fmt, en_fmt);
            }
            DocxBlock::Table(t) => {
                label_table(t, f_ctr.as_mut(), e_ctr.as_mut(), fn_fmt, en_fmt);
            }
            _ => {}
        }
    }
}

fn parse_vml_opacity(xml: &str) -> f64 {
    let Some(fill) = find_tag_blocks(xml, "fill").into_iter().next() else {
        return 0.22;
    };
    let Some(raw) = find_attr(split_block(fill).0, "opacity").map(str::trim) else {
        return 0.22;
    };
    if let Some(pct) = raw.strip_suffix('%') {
        pct.parse::<f64>()
            .ok()
            .map_or(0.22, |v| (v / 100.0).clamp(0.0, 1.0))
    } else if let Some(fixed) = raw.strip_suffix('f') {
        fixed
            .parse::<f64>()
            .ok()
            .map_or(0.22, |v| (v / 65536.0).clamp(0.0, 1.0))
    } else {
        raw.parse::<f64>().ok().map_or(0.22, |v| v.clamp(0.0, 1.0))
    }
}

pub(crate) fn extract_header_watermark(xml: &str) -> Option<DocxWatermark> {
    for shape in find_tag_blocks(xml, "shape") {
        let (attrs, body) = split_block(shape);
        let Some(tp) = find_tag_blocks(body, "textpath").into_iter().next() else {
            continue;
        };
        let Some(text) = find_attr(split_block(tp).0, "string")
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let style = find_attr(attrs, "style").unwrap_or("");
        let parsed_rot = style
            .split(';')
            .find_map(|decl| {
                let (k, v) = decl.split_once(':')?;
                k.trim()
                    .eq_ignore_ascii_case("rotation")
                    .then(|| v.trim().parse::<f64>().ok())
                    .flatten()
            })
            .unwrap_or(-45.0);
        let angle_deg = if !parsed_rot.is_finite() {
            -45.0
        } else if parsed_rot > 180.0 {
            parsed_rot - 360.0
        } else {
            parsed_rot
        };
        let raw_color = find_attr(attrs, "fillcolor").unwrap_or("#94a3b8").trim();
        let hex = raw_color.trim_start_matches('#');
        let color =
            if (hex.len() == 3 || hex.len() == 6) && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
                format!("#{hex}")
            } else {
                "#94a3b8".to_string()
            };
        return Some(DocxWatermark {
            text: text.to_string(),
            angle_deg,
            color,
            opacity: parse_vml_opacity(body),
        });
    }
    None
}
