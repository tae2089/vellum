//! The text of a note as stretches with their run formatting, and page field tokens (#3939).

use crate::docx::styles::w_attr;
use crate::xml_stream::{decode_entities_bounded, find_attr};

const PAGE_FORMATS: [(&str, &str); 13] = [
    ("arabic", "decimal"),
    ("arabicdash", "numberInDash"),
    ("circlenum", "decimalEnclosedCircle"),
    ("ganada", "ganada"),
    ("chosung", "chosung"),
    ("dbchar", "decimalFullWidth"),
    ("ordinal", "ordinal"),
    ("cardtext", "cardtext"),
    ("ordtext", "ordtext"),
    ("hex", "hex"),
    ("dbnum1", "dbnum1"),
    ("dbnum2", "dbnum2"),
    ("dbnum3", "decimalFullWidth"),
];

/// The `\*` switch that changes how a page number is written (#2992).
fn switch_format(instr: &str) -> Option<String> {
    instr.split("\\*").skip(1).find_map(|rest| {
        let name: String = rest
            .trim_start()
            .chars()
            .take_while(char::is_ascii_alphanumeric)
            .collect();
        let key = name.to_ascii_lowercase();
        // The capitalisation of `roman` and `alphabetic` picks the letter case.
        let upper = name.starts_with(|c: char| c.is_ascii_uppercase());
        let case = if upper { "upper" } else { "lower" };
        match key.as_str() {
            "roman" => Some(format!("{case}Roman")),
            "alphabetic" => Some(format!("{case}Letter")),
            _ => PAGE_FORMATS
                .iter()
                .find(|(switch, _)| *switch == key)
                .map(|(_, format)| (*format).to_string()),
        }
    })
}

/// The style a `STYLEREF` instruction names, quoted or not.
fn style_ref(rest: &str) -> Option<&str> {
    let name = match rest.strip_prefix('"') {
        Some(quoted) => quoted.split_once('"').map(|(name, _)| name),
        None => None,
    };
    name.filter(|n| !n.is_empty())
        .or_else(|| rest.split_whitespace().next())
}

/// The token layout replaces with a value, for a `PAGE`, `NUMPAGES`, `SECTION`,
/// `SECTIONPAGES` or `STYLEREF` instruction.
pub(crate) fn page_field_token(instr: &str) -> Option<String> {
    let instr = instr.trim_start();
    let end = instr
        .find(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .unwrap_or(instr.len());
    let word = instr[..end].to_ascii_uppercase();
    let value = match word.as_str() {
        "STYLEREF" => format!("STYLE:{}", style_ref(instr[end..].trim_start())?),
        "SECTION" | "SECTIONPAGES" => word,
        "PAGE" | "NUMPAGES" => {
            let format = switch_format(instr).map_or_else(String::new, |f| format!(":{f}"));
            format!("{word}{format}")
        }
        _ => return None,
    };
    Some(format!("\u{E000}{value}\u{E001}"))
}

/// A stretch of note text with the `w:rPr` of the run it came from.
pub(crate) struct Piece {
    pub(crate) text: String,
    pub(crate) rpr: String,
    pub(crate) link: Option<String>,
    pub(crate) page_field: Option<String>,
}

#[derive(Default)]
struct Field {
    instr: String,
    result: bool,
    token: Option<String>,
    shown: bool,
}

#[derive(Default)]
struct Reader {
    pieces: Vec<Piece>,
    rpr: String,
    pending: &'static str,
    tables: usize,
    link: Option<String>,
    fields: Vec<Field>,
    budget: usize,
}

impl Reader {
    fn push(&mut self, text: &str) {
        // Before its separator a field holds only its instruction, nested results included.
        if text.is_empty() || self.fields.iter().any(|f| !f.result) {
            return;
        }
        let before = if self.pieces.is_empty() {
            ""
        } else {
            self.pending
        };
        self.pending = "";
        let mut page_field = None;
        if let Some(field) = self.fields.last_mut()
            && let Some(token) = &field.token
        {
            // The saved result is one piece that layout replaces; the rest is dropped.
            if field.shown {
                return;
            }
            field.shown = true;
            page_field = Some(token.clone());
        }
        match self.pieces.last_mut() {
            Some(last)
                if page_field.is_none()
                    && last.page_field.is_none()
                    && last.rpr == self.rpr
                    && last.link == self.link =>
            {
                last.text.push_str(before);
                last.text.push_str(text);
            }
            _ => self.pieces.push(Piece {
                text: format!("{before}{text}"),
                rpr: self.rpr.clone(),
                link: self.link.clone(),
                page_field,
            }),
        }
    }

    fn field_char(&mut self, attrs: &str) {
        match w_attr(attrs, "fldCharType") {
            Some("begin") => self.fields.push(Field::default()),
            Some("separate") => {
                if let Some(field) = self.fields.last_mut() {
                    field.result = true;
                    field.token = page_field_token(&field.instr);
                }
            }
            Some("end") => self.end_field(),
            _ => {}
        }
    }

    fn end_field(&mut self) {
        if let Some(field) = self.fields.last_mut() {
            let closed = if field.result {
                field.token.clone()
            } else {
                page_field_token(&field.instr)
            };
            if closed.is_some() && !field.shown {
                // A field that saved no result still shows its number.
                field.result = true;
                field.token = closed;
                self.push("1");
            }
        }
        self.fields.pop();
    }

    fn text(&mut self, raw: &str) {
        let decoded = raw.replace("<![CDATA[", "").replace("]]>", "");
        let decoded =
            decode_entities_bounded(&decoded, &mut self.budget).unwrap_or(decoded.clone());
        self.push(&decoded);
    }
}

/// An external link by its relationship, else the bookmark `w:anchor` names (#3417).
fn link_of(attrs: &str) -> Option<String> {
    find_attr(attrs, "r:id")
        .map(str::to_string)
        .or_else(|| w_attr(attrs, "anchor").map(|a| format!("#{a}")))
}

/// The text of a note with its lines and table cells kept apart (#2592).
pub(crate) fn note_pieces(xml: &str) -> Vec<Piece> {
    let mut reader = Reader::default();
    let mut rest = xml;
    while let Some(open) = rest.find('<') {
        rest = &rest[open..];
        let Some(end) = rest.find('>') else { break };
        let tag = &rest[1..end];
        rest = &rest[end + 1..];
        let empty = tag.ends_with('/');
        let name = tag
            .split(|c: char| c.is_ascii_whitespace() || c == '/')
            .find(|part| !part.is_empty())
            .unwrap_or("");
        let attrs = tag[tag.find(name).map_or(0, |i| i + name.len())..].trim_end_matches('/');
        let closing = tag.starts_with('/');
        // The content of an element that is read as a whole, up to its closing tag.
        let mut whole = || {
            if empty {
                return "";
            }
            let close = format!("</w:{}>", name.trim_start_matches("w:"));
            let found = rest.find(&close);
            let body = &rest[..found.unwrap_or(rest.len())];
            rest = found.map_or("", |i| &rest[i + close.len()..]);
            body
        };
        match (closing, name) {
            (false, "w:pPr") => {
                whole();
            }
            (false, "w:rPr") => reader.rpr = whole().to_string(),
            (false, "w:t") => {
                let text = whole();
                reader.text(text);
            }
            (false, "w:instrText") => {
                let text = whole();
                if let Some(field) = reader.fields.last_mut() {
                    field.instr.push_str(text);
                }
            }
            (false, "w:r") => reader.rpr.clear(),
            (false, "w:br" | "w:cr") => reader.push("\n"),
            (false, "w:tab") => reader.push("\t"),
            (false, "w:tbl") => reader.tables += 1,
            (false, "w:hyperlink") => reader.link = link_of(attrs),
            (false, "w:fldChar") => reader.field_char(attrs),
            (false, "w:fldSimple") if !empty => {
                let instr = w_attr(attrs, "instr").unwrap_or("").to_string();
                let token = page_field_token(&instr);
                reader.fields.push(Field {
                    instr,
                    result: true,
                    token,
                    shown: false,
                });
            }
            (true, "w:p") => reader.pending = if reader.tables > 0 { " " } else { "\n" },
            (true, "w:tc") => reader.pending = " | ",
            (true, "w:tr") => reader.pending = "\n",
            (true, "w:tbl") => reader.tables = reader.tables.saturating_sub(1),
            (true, "w:hyperlink") => reader.link = None,
            (true, "w:fldSimple") => reader.end_field(),
            _ => {}
        }
    }
    reader.pieces
}
