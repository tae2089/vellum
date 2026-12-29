//! DOCX `ascii` / `hAnsi` / `eastAsia` font slot splitting without breaking combining accents (#3450, #3721).

use crate::docx::run_effects::DocxDirectionOverride;
use crate::docx::styles::{DocxStyleDef, run_style};
use crate::docx::types::{DocxRun, DocxRunStyle};

pub(crate) fn build_run_style(
    def: &DocxStyleDef,
    page_field: Option<String>,
    bdo: Option<DocxDirectionOverride>,
) -> DocxRunStyle {
    DocxRunStyle {
        page_field,
        direction_override: bdo,
        ..run_style(def)
    }
}

fn is_east_asia_char(c: char) -> bool {
    matches!(
        c as u32,
        0x1100..=0x11FF
            | 0x2E80..=0x9FFF
            | 0xAC00..=0xD7AF
            | 0xF900..=0xFAFF
            | 0xFE30..=0xFE4F
            | 0xFF00..=0xFFEF
    )
}

fn is_combining_mark(c: char) -> bool {
    matches!(
        c as u32,
        0x0300..=0x036F | 0x1AB0..=0x1AFF | 0x1DC0..=0x1DFF | 0x20D0..=0x20FF | 0xFE20..=0xFE2F
    )
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FontSlot {
    Ascii,
    HAnsi,
    EastAsia,
}

fn char_slot(c: char) -> FontSlot {
    if is_east_asia_char(c) {
        FontSlot::EastAsia
    } else if c.is_ascii() {
        FontSlot::Ascii
    } else {
        FontSlot::HAnsi
    }
}

pub(crate) fn push_split_runs(
    out: &mut Vec<DocxRun>,
    text: &str,
    base_style: &DocxRunStyle,
    ascii_font: &str,
    h_ansi_font: Option<&str>,
    ea_font: Option<&str>,
    mut make: impl FnMut(String, DocxRunStyle) -> DocxRun,
) {
    let pick = |slot: FontSlot| -> String {
        match slot {
            FontSlot::EastAsia => ea_font.or(h_ansi_font).unwrap_or(ascii_font).to_string(),
            FontSlot::HAnsi => h_ansi_font.unwrap_or(ascii_font).to_string(),
            FontSlot::Ascii => ascii_font.to_string(),
        }
    };
    let h_diff = h_ansi_font.is_some_and(|f| f != ascii_font);
    let e_diff = ea_font.is_some_and(|f| f != ascii_font);
    if !h_diff && !e_diff {
        out.push(make(text.to_string(), base_style.clone()));
        return;
    }
    let mut cur_slot: Option<FontSlot> = None;
    let mut buf = String::new();
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        let next_combining = chars.peek().is_some_and(|&n| is_combining_mark(n));
        let slot = if ch == ' ' || is_combining_mark(ch) {
            cur_slot.unwrap_or(FontSlot::Ascii)
        } else if ch.is_ascii() && next_combining {
            FontSlot::HAnsi
        } else {
            char_slot(ch)
        };
        if let Some(prev) = cur_slot
            && prev != slot
            && pick(prev) != pick(slot)
            && !buf.is_empty()
        {
            let mut st = base_style.clone();
            st.font_family = pick(prev);
            out.push(make(std::mem::take(&mut buf), st));
        }
        cur_slot = Some(slot);
        buf.push(ch);
    }
    if !buf.is_empty() {
        let mut st = base_style.clone();
        st.font_family = pick(cur_slot.unwrap_or(FontSlot::Ascii));
        out.push(make(buf, st));
    }
}

pub(crate) fn make_note_ref_run(
    id: String,
    custom: bool,
    is_endnote: bool,
    base_style: &DocxRunStyle,
) -> DocxRun {
    let mut nst = base_style.clone();
    nst.font_size = (base_style.font_size * 0.78).max(7.0);
    let text = if custom {
        String::new()
    } else {
        format!("[{id}]")
    };
    DocxRun {
        text,
        style: nst,
        hyperlink: None,
        tooltip: None,
        bookmarks: None,
        footnote_ref_id: (!is_endnote).then_some(id.clone()),
        endnote_ref_id: is_endnote.then_some(id),
    }
}
