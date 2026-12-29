//! DOCX inline paragraph child walker: runs, hyperlinks, bookmarks, notes, PAGE field (#3892).

use std::collections::HashMap;

use crate::docx::media::{parse_drawing_image, parse_omml_run, parse_ruby_run};
use crate::docx::paragraphs::{direct_inline_children, extract_run_text};
use crate::docx::run_effects::DocxDirectionOverride;
use crate::docx::sections::PAGE_FIELD_TOKEN;
use crate::docx::styles::{DocxStyleDef, parse_rpr_style, w_attr};
use crate::docx::types::{DocxRun, DocxRunStyle};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::find_attr;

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

#[derive(Default)]
struct RunMeta {
    hyperlink: Option<String>,
    tooltip: Option<String>,
    bookmarks: Option<Vec<String>>,
    bdo: Option<DocxDirectionOverride>,
    next_bdo_group: usize,
}

fn make_run(text: String, style: DocxRunStyle, meta: &mut RunMeta) -> DocxRun {
    DocxRun {
        text,
        style,
        hyperlink: meta.hyperlink.clone(),
        tooltip: meta.tooltip.clone(),
        bookmarks: meta.bookmarks.take(),
        footnote_ref_id: None,
        endnote_ref_id: None,
    }
}

fn push_split_runs(
    out: &mut Vec<DocxRun>,
    text: &str,
    base_style: &DocxRunStyle,
    ea_font: Option<&str>,
    meta: &mut RunMeta,
) {
    let Some(ea) = ea_font.filter(|f| *f != base_style.font_family) else {
        out.push(make_run(text.to_string(), base_style.clone(), meta));
        return;
    };
    let mut has_ea = false;
    let mut has_latin = false;
    for ch in text.chars() {
        if is_east_asia_char(ch) {
            has_ea = true;
        } else if ch.is_ascii_alphanumeric() {
            has_latin = true;
        }
    }
    if !has_ea {
        out.push(make_run(text.to_string(), base_style.clone(), meta));
        return;
    }
    if !has_latin {
        let mut st = base_style.clone();
        st.font_family = ea.to_string();
        out.push(make_run(text.to_string(), st, meta));
        return;
    }
    let mut cur_ea = is_east_asia_char(text.chars().next().unwrap_or(' '));
    let mut buf = String::new();
    for ch in text.chars() {
        let ch_ea = if ch == ' ' {
            cur_ea
        } else {
            is_east_asia_char(ch)
        };
        if ch_ea != cur_ea && !buf.is_empty() {
            let mut st = base_style.clone();
            if cur_ea {
                st.font_family = ea.to_string();
            }
            out.push(make_run(std::mem::take(&mut buf), st, meta));
            cur_ea = ch_ea;
        }
        buf.push(ch);
    }
    if !buf.is_empty() {
        let mut st = base_style.clone();
        if cur_ea {
            st.font_family = ea.to_string();
        }
        out.push(make_run(buf, st, meta));
    }
}

#[derive(Default)]
struct FieldState {
    in_field: bool,
    in_result: bool,
    instr: String,
}

#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
fn walk_inline(
    xml: &str,
    eff: &DocxStyleDef,
    base_style: &DocxRunStyle,
    rels: &HashMap<String, SheetRel>,
    meta: &mut RunMeta,
    field: &mut FieldState,
    decode_budget: &mut usize,
    run_count: &mut usize,
    max_runs: usize,
    out: &mut Vec<DocxRun>,
) {
    for (kind, blk) in direct_inline_children(xml) {
        if kind == "bookmarkStart" {
            let attrs = split_block(blk).0;
            if let Some(name) = w_attr(attrs, "name")
                && !name.starts_with('_')
            {
                meta.bookmarks
                    .get_or_insert_with(Vec::new)
                    .push(name.to_string());
            }
            continue;
        }
        if kind == "ins" {
            walk_inline(
                split_block(blk).1,
                eff,
                base_style,
                rels,
                meta,
                field,
                decode_budget,
                run_count,
                max_runs,
                out,
            );
            continue;
        }
        if kind == "bdo" {
            let (attrs, body) = split_block(blk);
            let prev = meta.bdo.clone();
            if let Some(dir) = w_attr(attrs, "val")
                && matches!(dir, "rtl" | "ltr")
            {
                meta.next_bdo_group += 1;
                meta.bdo = Some(DocxDirectionOverride {
                    direction: if dir == "rtl" { "rtl" } else { "ltr" },
                    group: meta.next_bdo_group,
                });
            }
            walk_inline(
                body,
                eff,
                base_style,
                rels,
                meta,
                field,
                decode_budget,
                run_count,
                max_runs,
                out,
            );
            meta.bdo = prev;
            continue;
        }
        if kind == "hyperlink" {
            let (attrs, body) = split_block(blk);
            let prev_link = meta.hyperlink.take();
            let prev_tip = meta.tooltip.take();
            let anchor = w_attr(attrs, "anchor");
            let rid = find_attr(attrs, "r:id").or_else(|| find_attr(attrs, "id"));
            let external_target = rid.and_then(|id| rels.get(id)).and_then(|r| {
                let t = r.target.strip_prefix("word/").unwrap_or(&r.target);
                let lower = t.to_ascii_lowercase();
                (lower.starts_with("http://")
                    || lower.starts_with("https://")
                    || lower.starts_with("mailto:"))
                .then(|| t.to_string())
            });
            meta.hyperlink = match (external_target, anchor) {
                (Some(ext), Some(a)) => {
                    let base = ext.split('#').next().unwrap_or(&ext);
                    Some(format!("{base}#{a}"))
                }
                (Some(ext), None) => Some(ext),
                (None, Some(a)) => Some(format!("#{a}")),
                (None, None) => None,
            };
            meta.tooltip = w_attr(attrs, "tooltip").map(str::to_string);
            walk_inline(
                body,
                eff,
                base_style,
                rels,
                meta,
                field,
                decode_budget,
                run_count,
                max_runs,
                out,
            );
            meta.hyperlink = prev_link;
            meta.tooltip = prev_tip;
            continue;
        }
        if kind == "oMath" {
            if let Some(run) = parse_omml_run(blk, base_style, decode_budget) {
                out.push(run);
            }
            continue;
        }
        if kind == "ruby" {
            if let Some(run) = parse_ruby_run(blk, base_style, decode_budget) {
                out.push(run);
            }
            continue;
        }
        if kind != "r" {
            continue;
        }
        let r_body = split_block(blk).1;
        if !find_tag_blocks(r_body, "pict").is_empty() {
            continue;
        }
        if r_body.contains("txbxContent") {
            continue;
        }
        if let Some(img) = parse_drawing_image(r_body, rels) {
            let mut st = base_style.clone();
            st.inline = Some(img);
            out.push(DocxRun {
                text: String::new(),
                style: st,
                hyperlink: None,
                tooltip: None,
                bookmarks: None,
                footnote_ref_id: None,
                endnote_ref_id: None,
            });
            continue;
        }
        if let Some(fc) = find_tag_blocks(r_body, "fldChar").into_iter().next() {
            match w_attr(split_block(fc).0, "fldCharType") {
                Some("begin") => {
                    field.in_field = true;
                    field.in_result = false;
                    field.instr.clear();
                }
                Some("separate") => field.in_result = true,
                Some("end") => {
                    field.in_field = false;
                    field.in_result = false;
                    field.instr.clear();
                }
                _ => {}
            }
            continue;
        }
        if field.in_field && !field.in_result {
            if let Some(it) = find_tag_blocks(r_body, "instrText").into_iter().next() {
                field.instr.push_str(split_block(it).1);
            }
            continue;
        }
        let mut r_def = eff.clone();
        if let Some(rpr) = find_tag_blocks(r_body, "rPr").into_iter().next() {
            r_def.apply_over(&parse_rpr_style(split_block(rpr).1));
        }
        if r_def.vanish == Some(true) {
            continue;
        }
        if let Some(fn_ref) = find_tag_blocks(r_body, "footnoteReference")
            .into_iter()
            .next()
            && let Some(id) = w_attr(split_block(fn_ref).0, "id")
        {
            let mut st = base_style.clone();
            st.font_size = base_style.font_size * 0.78;
            out.push(DocxRun {
                text: format!("[{id}]"),
                style: st,
                hyperlink: None,
                tooltip: None,
                bookmarks: None,
                footnote_ref_id: Some(id.to_string()),
                endnote_ref_id: None,
            });
            continue;
        }
        if let Some(en_ref) = find_tag_blocks(r_body, "endnoteReference")
            .into_iter()
            .next()
            && let Some(id) = w_attr(split_block(en_ref).0, "id")
        {
            let mut st = base_style.clone();
            st.font_size = base_style.font_size * 0.78;
            out.push(DocxRun {
                text: format!("[{id}]"),
                style: st,
                hyperlink: None,
                tooltip: None,
                bookmarks: None,
                footnote_ref_id: None,
                endnote_ref_id: Some(id.to_string()),
            });
            continue;
        }
        let text = extract_run_text(r_body, decode_budget);
        if text.is_empty() || *run_count >= max_runs {
            continue;
        }
        *run_count += 1;
        let page_field =
            (field.in_field && field.in_result && field.instr.trim().eq_ignore_ascii_case("PAGE"))
                .then(|| PAGE_FIELD_TOKEN.to_string());
        let st = DocxRunStyle {
            bold: r_def.bold.unwrap_or(base_style.bold),
            italic: r_def.italic.unwrap_or(base_style.italic),
            underline: r_def.underline.unwrap_or(base_style.underline),
            strike: r_def.strike.unwrap_or(base_style.strike),
            font_size: r_def.font_size.unwrap_or(base_style.font_size),
            color: r_def
                .color
                .clone()
                .unwrap_or_else(|| base_style.color.clone()),
            highlight: r_def
                .highlight
                .clone()
                .or_else(|| base_style.highlight.clone()),
            font_family: r_def
                .font_family
                .clone()
                .unwrap_or_else(|| base_style.font_family.clone()),
            east_asia_font_family: None,
            page_field,
            inline: None,
            ruby: None,
            shading: r_def.shading.clone().or_else(|| base_style.shading.clone()),
            shading_pattern: r_def
                .shading_pattern
                .clone()
                .or_else(|| base_style.shading_pattern.clone()),
            text_border: r_def
                .text_border
                .clone()
                .or_else(|| base_style.text_border.clone()),
            direction_override: meta.bdo.clone(),
            east_asian_layout: r_def
                .east_asian_layout
                .clone()
                .or_else(|| base_style.east_asian_layout.clone()),
        };
        push_split_runs(out, &text, &st, r_def.east_asia_font.as_deref(), meta);
    }
}

pub(crate) fn parse_para_inline_runs(
    p_body: &str,
    eff: &DocxStyleDef,
    base_style: &DocxRunStyle,
    rels: &HashMap<String, SheetRel>,
    run_count: &mut usize,
    max_runs: usize,
) -> Vec<DocxRun> {
    let mut out = Vec::new();
    let mut meta = RunMeta::default();
    let mut field = FieldState::default();
    let mut decode_budget = 0usize;
    walk_inline(
        p_body,
        eff,
        base_style,
        rels,
        &mut meta,
        &mut field,
        &mut decode_budget,
        run_count,
        max_runs,
        &mut out,
    );
    out
}
