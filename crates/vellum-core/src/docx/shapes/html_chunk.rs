//! Bounded HTML fragment to WordprocessingML conversion for DOCX altChunk.

use std::fmt::Write as _;

use crate::xml_entities::{InvalidXmlCharPolicy, decode_xml_entities};

use super::html_style::{Rules, Style};

use super::html_tokens::{HtmlTag, Token, Tokens};

fn escaped_push(out: &mut String, text: &str) {
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(ch),
        }
    }
}

pub(super) const MAX_EXPANDED: usize = 32 * 1024 * 1024;

pub(crate) fn text_chunk_to_word(raw: &str) -> Option<String> {
    let mut out = String::new();
    for line in raw.lines().map(str::trim).filter(|line| !line.is_empty()) {
        let expansion = line
            .len()
            .saturating_add(64)
            .saturating_add(4 * line.bytes().filter(|b| *b == b'&').count())
            .saturating_add(3 * line.bytes().filter(|b| matches!(b, b'<' | b'>')).count());
        if out.len().saturating_add(expansion) > MAX_EXPANDED {
            return None;
        }
        out.push_str("<w:p><w:r><w:t>");
        escaped_push(&mut out, line);
        out.push_str("</w:t></w:r></w:p>");
    }
    Some(out)
}

#[derive(Default)]
struct Table {
    rows: Vec<Vec<String>>,
    cell: Option<String>,
    fill: Option<String>,
}

struct Builder<'a> {
    out: String,
    runs: String,
    toggles: [usize; 3],
    tables: Vec<Table>,
    ignored_tables: usize,
    rules: Rules<'a>,
    styles: Vec<(String, Style)>,
    in_head: bool,
    generated: usize,
}

impl Builder<'_> {
    fn add(&mut self, xml: &str) {
        self.tables
            .last_mut()
            .and_then(|t| t.cell.as_mut())
            .unwrap_or(&mut self.out)
            .push_str(xml);
    }

    fn paragraph(&mut self) {
        let runs = std::mem::take(&mut self.runs);
        if !runs.is_empty() {
            self.add("<w:p>");
            self.add(&runs);
            self.add("</w:p>");
        }
    }

    fn end_cell(&mut self) {
        self.paragraph();
        let Some(table) = self.tables.last_mut() else {
            return;
        };
        let Some(cell) = table.cell.take() else {
            return;
        };
        let mut xml = String::from("<w:tc>");
        if let Some(fill) = table.fill.take() {
            let _ = write!(
                xml,
                "<w:tcPr><w:shd w:val=\"clear\" w:fill=\"{fill}\"/></w:tcPr>"
            );
        }
        xml.push_str(&cell);
        if !cell.ends_with("</w:p>") {
            xml.push_str("<w:p/>");
        }
        xml.push_str("</w:tc>");
        if let Some(row) = table.rows.last_mut() {
            row.push(xml);
        }
    }

    fn end_table(&mut self) {
        self.end_cell();
        let Some(mut table) = self.tables.pop() else {
            return;
        };
        table.rows.retain(|row| !row.is_empty());
        let columns = table.rows.iter().map(Vec::len).max().unwrap_or(0);
        if columns == 0 {
            return;
        }
        self.add("<w:tbl><w:tblPr><w:tblBorders>");
        for edge in ["top", "left", "bottom", "right", "insideH", "insideV"] {
            self.add(&format!("<w:{edge} w:val=\"single\" w:sz=\"4\"/>"));
        }
        self.add("</w:tblBorders></w:tblPr><w:tblGrid>");
        self.add(&"<w:gridCol w:w=\"2400\"/>".repeat(columns));
        self.add("</w:tblGrid>");
        for row in table.rows {
            self.add("<w:tr>");
            for cell in row {
                self.add(&cell);
            }
            self.add("</w:tr>");
        }
        self.add("</w:tbl>");
    }

    fn table_tag(&mut self, tag: &HtmlTag<'_>) {
        if tag.name == "table" {
            if tag.closing {
                if self.ignored_tables == 0 {
                    self.end_table();
                } else {
                    self.ignored_tables -= 1;
                }
            } else if self.tables.len() < 8 {
                self.paragraph();
                self.tables.push(Table::default());
            } else {
                self.ignored_tables += 1;
            }
        } else if self.ignored_tables == 0 {
            self.end_cell();
            if !tag.closing
                && let Some(table) = self.tables.last_mut()
            {
                if table.rows.is_empty() || tag.name == "tr" {
                    table.rows.push(Vec::new());
                }
                if tag.name != "tr" {
                    table.cell = Some(String::new());
                    table.fill = self.rules.apply(tag, Style::default()).fill;
                }
            }
        }
    }

    fn tag(&mut self, tag: HtmlTag<'_>) {
        if tag.name == "head" {
            self.in_head = !tag.closing;
            return;
        }
        if self.in_head {
            return;
        }
        match tag.name.as_str() {
            "b" | "strong" | "i" | "em" | "u" => {
                let index = match tag.name.as_str() {
                    "b" | "strong" => 0,
                    "i" | "em" => 1,
                    _ => 2,
                };
                let n = &mut self.toggles[index];
                *n = if tag.closing {
                    n.saturating_sub(1)
                } else if tag.self_closing {
                    *n
                } else {
                    *n + 1
                };
            }
            "table" | "tr" | "td" | "th" => self.table_tag(&tag),
            "p" | "div" | "li" | "br" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => self.paragraph(),
            _ => {}
        }
        if tag.self_closing
            || matches!(
                tag.name.as_str(),
                "br" | "img" | "hr" | "meta" | "link" | "input" | "col"
            )
        {
            return;
        }
        if tag.closing {
            if let Some(at) = self.styles.iter().rposition(|(name, _)| *name == tag.name) {
                self.styles.truncate(at);
            }
        } else if self.styles.len() < 256 {
            let inherited = self
                .styles
                .last()
                .map_or_else(Style::default, |(_, style)| style.clone());
            let style = self.rules.apply(&tag, inherited);
            self.styles.push((tag.name, style));
        }
    }

    fn text(&mut self, raw: &str) {
        if self.in_head {
            return;
        }
        let raw = raw.replace("&nbsp;", " ");
        let raw = decode_xml_entities(&raw, InvalidXmlCharPolicy::Strip);
        if raw.trim().is_empty() && self.runs.is_empty() {
            return;
        }
        let mut props = String::new();
        let style = self
            .styles
            .last()
            .map_or_else(Style::default, |(_, style)| style.clone());
        for (i, (enabled, xml)) in [
            (style.bold, "<w:b/>"),
            (style.italic, "<w:i/>"),
            (style.underline, "<w:u w:val=\"single\"/>"),
        ]
        .into_iter()
        .enumerate()
        {
            if enabled || self.toggles[i] > 0 {
                props.push_str(xml);
            }
        }
        if let Some(color) = style.color {
            let _ = write!(props, "<w:color w:val=\"{color}\"/>");
        }
        if let Some(size) = style.half_points {
            let _ = write!(props, "<w:sz w:val=\"{size}\"/>");
        }
        if let Some(fill) = style.fill {
            let _ = write!(props, "<w:shd w:val=\"clear\" w:fill=\"{fill}\"/>");
        }
        let before = self.runs.len();
        self.runs.push_str("<w:r>");
        if !props.is_empty() {
            let _ = write!(self.runs, "<w:rPr>{props}</w:rPr>");
        }
        self.runs.push_str("<w:t xml:space=\"preserve\">");
        let space = |ch: char| ch.is_whitespace() || ch == '\u{feff}';
        if raw.starts_with(space) {
            self.runs.push(' ');
        }
        for (i, word) in raw.split(space).filter(|part| !part.is_empty()).enumerate() {
            if i != 0 {
                self.runs.push(' ');
            }
            escaped_push(&mut self.runs, word);
        }
        if !raw.trim().is_empty() && raw.ends_with(space) {
            self.runs.push(' ');
        }
        self.runs.push_str("</w:t></w:r>");
        self.generated += self.runs.len() - before;
    }
}

/// The ZIP budget limits input bytes; separate caps bound the generated WordprocessingML.
pub(crate) fn html_chunk_to_word(raw: &str) -> Option<String> {
    let mut builder = Builder {
        out: String::new(),
        runs: String::new(),
        toggles: [0; 3],
        tables: Vec::new(),
        ignored_tables: 0,
        rules: Rules::parse(raw),
        styles: Vec::new(),
        in_head: false,
        generated: 0,
    };
    for (i, token) in Tokens::new(raw).enumerate() {
        if i == 250_000 || builder.generated > MAX_EXPANDED {
            return None;
        }
        match token {
            Token::Tag(tag) => builder.tag(tag),
            Token::Text(text) => builder.text(text),
            Token::Styles(_) => {}
        }
    }
    while !builder.tables.is_empty() {
        builder.end_table();
    }
    builder.paragraph();
    (builder.out.len() <= MAX_EXPANDED).then_some(builder.out)
}
