//! DOCX footnote/endnote sequential label resolution (#1218, #2434) and header VML watermark (#1703).

use crate::docx::numbering_fmt::format_num_value;
use crate::docx::page_types::DocxPageSetup;
use crate::docx::run_effects::DocxWatermark;
use crate::docx::types::{DocxBlock, DocxFootnote, DocxRun, DocxTable};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::find_attr;

/// Numbers the notes of one part in the order they are referenced.
struct Labeler<'a> {
    notes: &'a mut Vec<DocxFootnote>,
    used: Vec<String>,
    sequence: usize,
}

impl<'a> Labeler<'a> {
    fn new(notes: &'a mut Vec<DocxFootnote>) -> Self {
        Self {
            notes,
            used: Vec::new(),
            sequence: 0,
        }
    }

    /// A section starts its own count; `start` moves the first number (#2611).
    fn section(&mut self, start: Option<usize>, restart: bool, first: bool) {
        if first || restart {
            self.sequence = start.unwrap_or(1).saturating_sub(1);
        }
    }

    fn apply(&mut self, id: &str, run: &mut DocxRun, next: Option<&mut DocxRun>, format: &str) {
        let Some(note) = self.notes.iter_mut().find(|n| n.id == id) else {
            return;
        };
        // A custom mark is literal text after the reference; it stays on the visible glyph.
        let mut mark = None;
        if run.text.is_empty()
            && let Some(next) = next
            && let Some(first) = next.text.chars().next()
        {
            next.text.drain(..first.len_utf8());
            mark = Some(first.to_string());
        }
        if !self.used.iter().any(|used| used == id) {
            let label = mark.unwrap_or_else(|| {
                self.sequence = self.sequence.saturating_add(1);
                format!(
                    "[{}]",
                    format_num_value(self.sequence, format, &mut Vec::new())
                )
            });
            if label != format!("[{id}]") {
                note.label = Some(label);
            }
            self.used.push(id.to_string());
        }
        run.text = note.label.clone().unwrap_or_else(|| format!("[{id}]"));
    }

    /// The notes in reference order, with or without those nothing points at (#2631).
    fn ordered(self, keep_unused: bool) {
        let mut rest = std::mem::take(self.notes);
        for id in &self.used {
            if let Some(at) = rest.iter().position(|n| &n.id == id) {
                self.notes.push(rest.remove(at));
            }
        }
        if keep_unused {
            self.notes.append(&mut rest);
        }
    }
}

struct Labelers<'a> {
    foot: Option<Labeler<'a>>,
    end: Option<Labeler<'a>>,
    footnote_format: String,
    endnote_format: String,
}

impl Labelers<'_> {
    fn enter(&mut self, setup: &DocxPageSetup, first: bool) {
        let format = |f: &Option<String>| f.clone().unwrap_or_else(|| "decimal".to_string());
        self.footnote_format = format(&setup.footnote_format);
        self.endnote_format = format(&setup.endnote_format);
        if let Some(foot) = &mut self.foot {
            foot.section(
                setup.footnote_start,
                setup.footnote_restart == Some(true),
                first,
            );
        }
        if let Some(end) = &mut self.end {
            end.section(setup.endnote_start, false, first);
        }
    }

    fn runs(&mut self, runs: &mut [DocxRun]) {
        for i in 0..runs.len() {
            let (head, tail) = runs.split_at_mut(i + 1);
            let run = &mut head[i];
            if let Some(id) = run.footnote_ref_id.clone()
                && let Some(foot) = &mut self.foot
            {
                foot.apply(&id, run, tail.first_mut(), &self.footnote_format);
            }
            if let Some(id) = run.endnote_ref_id.clone()
                && let Some(end) = &mut self.end
            {
                end.apply(&id, run, tail.first_mut(), &self.endnote_format);
            }
        }
    }

    /// A nested table sits before the cell paragraph at its `before` index.
    fn table(&mut self, table: &mut DocxTable) {
        for cell in table.rows.iter_mut().flatten() {
            let mut nested = cell.nested_tables.take();
            for i in 0..=cell.paragraphs.len() {
                for entry in nested.iter_mut().flatten() {
                    if entry.before == i {
                        self.table(&mut entry.table);
                    }
                }
                if let Some(p) = cell.paragraphs.get_mut(i) {
                    self.runs(&mut p.runs);
                }
            }
            cell.nested_tables = nested;
        }
    }
}

/// Writes the note numbers into the references and orders the notes as they are read.
pub(crate) fn resolve_note_labels(
    blocks: &mut [DocxBlock],
    footnotes: Option<&mut Vec<DocxFootnote>>,
    endnotes: Option<&mut Vec<DocxFootnote>>,
    setup: &DocxPageSetup,
) {
    let mut labelers = Labelers {
        foot: footnotes.map(Labeler::new),
        end: endnotes.map(Labeler::new),
        footnote_format: String::new(),
        endnote_format: String::new(),
    };
    labelers.enter(setup, true);
    for block in blocks {
        match block {
            DocxBlock::SectionBreak(brk) => labelers.enter(&brk.page_setup, false),
            DocxBlock::Paragraph(p) => labelers.runs(&mut p.runs),
            DocxBlock::Table(table) => labelers.table(table),
            _ => {}
        }
    }
    if let Some(foot) = labelers.foot {
        foot.ordered(true);
    }
    if let Some(end) = labelers.end {
        end.ordered(false);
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
