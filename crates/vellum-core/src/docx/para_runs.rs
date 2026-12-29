//! DOCX inline paragraph child walker: runs, hyperlinks, bookmarks, notes, math, hAnsi (#3892).

use std::collections::HashMap;

use crate::docx::hansi::{build_run_style, make_note_ref_run, push_split_runs};
use crate::docx::math::parse_omml_runs;
use crate::docx::media::{parse_drawing_image, parse_ruby_run, parse_vml_image};
use crate::docx::para_text::{RunSeg, direct_inline_children, extract_run_segments};
use crate::docx::run_effects::DocxDirectionOverride;
use crate::docx::sections::PAGE_FIELD_TOKEN;
use crate::docx::styles::{DocxStyleDef, ParsedStyles, parse_rpr_style, resolve_style, w_attr};
use crate::docx::types::{DocxInlineMedia, DocxRun, DocxRunStyle};
use crate::docx::vml_legacy::{
    extract_ff_data_text, parse_hyperlink_candidate, parse_hyperlink_instr,
};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;

const DOCX_MAX_HYPERLINK_LENGTH: usize = 2048;
pub(crate) const PAGE_BREAK_SENTINEL: &str = "\u{E00E}";

#[derive(Default)]
struct RunMeta {
    hyperlink: Option<String>,
    tooltip: Option<String>,
    bookmarks: Option<Vec<String>>,
    bdo: Option<DocxDirectionOverride>,
    next_bdo_group: usize,
}

#[derive(Default)]
struct FieldState {
    in_field: bool,
    in_result: bool,
    instr: String,
    ff_text: Option<String>,
    has_saved_link: bool,
    saved_link: Option<String>,
}

pub(crate) struct InlineWalkCtx<'a> {
    pub eff: &'a DocxStyleDef,
    pub base_style: &'a DocxRunStyle,
    pub styles: &'a ParsedStyles,
    pub rels: &'a HashMap<String, SheetRel>,
    pub run_count: &'a mut usize,
    pub max_runs: usize,
    pub warnings: &'a mut Vec<String>,
    meta: RunMeta,
    field: FieldState,
    decode_budget: usize,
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

fn push_unique_warning(warnings: &mut Vec<String>, msg: String) {
    if !warnings.contains(&msg) {
        warnings.push(msg);
    }
}

fn apply_char_style(r_def: &mut DocxStyleDef, rpr_body: &str, styles: &ParsedStyles) {
    if let Some(rs) = find_tag_blocks(rpr_body, "rStyle").into_iter().next()
        && let Some(id) = w_attr(split_block(rs).0, "val")
        && styles.styles.contains_key(id)
    {
        r_def.apply_rpr_over(&resolve_style(styles, Some(id)));
    }
    r_def.apply_rpr_over(&parse_rpr_style(rpr_body));
}

fn handle_fld_char(fc: &str, ctx: &mut InlineWalkCtx<'_>, out: &mut Vec<DocxRun>) {
    let (attrs, body) = split_block(fc);
    match w_attr(attrs, "fldCharType") {
        Some("begin") => {
            ctx.field.in_field = true;
            ctx.field.in_result = false;
            ctx.field.instr.clear();
            ctx.field.ff_text = find_tag_blocks(body, "ffData")
                .into_iter()
                .next()
                .and_then(|ff| extract_ff_data_text(split_block(ff).1));
        }
        Some("separate") => {
            ctx.field.in_result = true;
            if let Some(url) = parse_hyperlink_instr(&ctx.field.instr) {
                ctx.field.has_saved_link = true;
                ctx.field.saved_link = ctx.meta.hyperlink.replace(url);
            }
        }
        Some("end") => {
            if let Some(txt) = ctx.field.ff_text.take() {
                out.push(make_run(txt, ctx.base_style.clone(), &mut ctx.meta));
            }
            if ctx.field.has_saved_link {
                ctx.meta.hyperlink = ctx.field.saved_link.take();
                ctx.field.has_saved_link = false;
            }
            ctx.field.in_field = false;
            ctx.field.in_result = false;
            ctx.field.instr.clear();
        }
        _ => {}
    }
}

fn handle_hyperlink(attrs: &str, body: &str, ctx: &mut InlineWalkCtx<'_>, out: &mut Vec<DocxRun>) {
    let prev_link = ctx.meta.hyperlink.take();
    let prev_tip = ctx.meta.tooltip.take();
    if let Some(url) = parse_hyperlink_candidate(attrs, ctx.rels) {
        if url.len() > DOCX_MAX_HYPERLINK_LENGTH {
            push_unique_warning(
                ctx.warnings,
                format!(
                    "DOCX hyperlink exceeded maximum length ({DOCX_MAX_HYPERLINK_LENGTH}) and was omitted."
                ),
            );
        } else {
            ctx.meta.hyperlink = Some(url);
        }
    }
    ctx.meta.tooltip = w_attr(attrs, "tooltip").map(str::to_string);
    walk_inline(body, ctx, out);
    ctx.meta.hyperlink = prev_link;
    ctx.meta.tooltip = prev_tip;
}

fn walk_inline(xml: &str, ctx: &mut InlineWalkCtx<'_>, out: &mut Vec<DocxRun>) {
    for (kind, blk) in direct_inline_children(xml) {
        match kind {
            "bookmarkStart" => {
                if let Some(name) = w_attr(split_block(blk).0, "name")
                    && !name.starts_with('_')
                {
                    ctx.meta
                        .bookmarks
                        .get_or_insert_with(Vec::new)
                        .push(name.to_string());
                }
            }
            "ins" | "moveTo" => walk_inline(split_block(blk).1, ctx, out),
            "bdo" => {
                let (attrs, body) = split_block(blk);
                let prev = ctx.meta.bdo.clone();
                if let Some(dir) = w_attr(attrs, "val")
                    && matches!(dir, "rtl" | "ltr")
                {
                    ctx.meta.next_bdo_group += 1;
                    ctx.meta.bdo = Some(DocxDirectionOverride {
                        direction: if dir == "rtl" { "rtl" } else { "ltr" },
                        group: ctx.meta.next_bdo_group,
                    });
                }
                walk_inline(body, ctx, out);
                ctx.meta.bdo = prev;
            }
            "hyperlink" => {
                let (a, b) = split_block(blk);
                handle_hyperlink(a, b, ctx, out);
            }
            "oMath" => out.extend(parse_omml_runs(blk, ctx.base_style, &mut ctx.decode_budget)),
            "ruby" => {
                if let Some(run) = parse_ruby_run(blk, ctx.base_style, &mut ctx.decode_budget) {
                    out.push(run);
                }
            }
            "subDoc" => out.push(make_run(
                "[Unsupported subdocument]".to_string(),
                ctx.base_style.clone(),
                &mut ctx.meta,
            )),
            "fldSimple" => {
                let (attrs, body) = split_block(blk);
                let instr_raw = w_attr(attrs, "instr").unwrap_or("").trim();
                let instr =
                    crate::xml_stream::decode_entities_bounded(instr_raw, &mut ctx.decode_budget)
                        .unwrap_or_else(|_| instr_raw.to_string());
                let prev = std::mem::replace(
                    &mut ctx.field,
                    FieldState {
                        in_field: true,
                        in_result: true,
                        instr: instr.clone(),
                        ff_text: None,
                        has_saved_link: false,
                        saved_link: None,
                    },
                );
                let prev_link = ctx.meta.hyperlink.clone();
                if let Some(rest) = instr
                    .strip_prefix("REF ")
                    .or_else(|| instr.strip_prefix("ref "))
                    && rest.contains("\\h")
                {
                    let name = rest
                        .split_whitespace()
                        .next()
                        .unwrap_or("")
                        .trim_matches('"');
                    if !name.is_empty() {
                        ctx.meta.hyperlink = Some(format!("#{name}"));
                    }
                }
                walk_inline(body, ctx, out);
                ctx.meta.hyperlink = prev_link;
                ctx.field = prev;
            }
            "r" => handle_run(split_block(blk).1, ctx, out),
            _ => {}
        }
    }
}

#[allow(clippy::too_many_lines)]
fn handle_run(r_body: &str, ctx: &mut InlineWalkCtx<'_>, out: &mut Vec<DocxRun>) {
    if !find_tag_blocks(r_body, "pict").is_empty() || !find_tag_blocks(r_body, "object").is_empty()
    {
        if let Some(img) = parse_vml_image(r_body, ctx.rels) {
            let mut st = ctx.base_style.clone();
            st.inline = Some(DocxInlineMedia::Image(img));
            out.push(make_run(String::new(), st, &mut ctx.meta));
        } else if !r_body.contains("textpath")
            && !r_body.contains("txbxContent")
            && !find_tag_blocks(r_body, "pict").is_empty()
        {
            push_unique_warning(
                ctx.warnings,
                "Unsupported legacy VML picture omitted.".to_string(),
            );
        }
        return;
    }
    if r_body.contains("txbxContent") {
        // Inline textbox shapes are attached by `docx.rs` when sibling text exists.
        if !r_body.contains("<wp:anchor") {
            let mut numbering = crate::docx::numbering::DocxNumbering::default();
            let mut rc = 0usize;
            for sh in crate::docx::shapes::parse_drawing_shapes(
                r_body,
                ctx.styles,
                &mut numbering,
                ctx.rels,
                &mut rc,
                ctx.max_runs,
            ) {
                if sh.textbox.as_ref().is_some_and(|t| !t.table_xml.is_empty())
                    && sh.fill.is_none()
                    && sh.stroke.is_none()
                {
                    continue;
                }
                let mut st = ctx.base_style.clone();
                st.inline = Some(DocxInlineMedia::Shape(Box::new(sh)));
                out.push(make_run(String::new(), st, &mut ctx.meta));
            }
        }
        return;
    }
    if let Some(img) = parse_drawing_image(r_body, ctx.rels) {
        let mut st = ctx.base_style.clone();
        st.inline = Some(DocxInlineMedia::Image(img));
        out.push(make_run(String::new(), st, &mut ctx.meta));
        return;
    }
    if let Some(fc) = find_tag_blocks(r_body, "fldChar").into_iter().next() {
        handle_fld_char(fc, ctx, out);
        return;
    }
    if ctx.field.in_field && !ctx.field.in_result {
        if let Some(it) = find_tag_blocks(r_body, "instrText").into_iter().next() {
            ctx.field.instr.push_str(split_block(it).1);
        }
        return;
    }
    let mut r_def = ctx.eff.clone();
    if let Some(rpr) = find_tag_blocks(r_body, "rPr").into_iter().next() {
        apply_char_style(&mut r_def, split_block(rpr).1, ctx.styles);
    }
    if r_def.vanish == Some(true) {
        return;
    }
    let segs = extract_run_segments(r_body, &mut ctx.decode_budget);
    if segs.is_empty() {
        return;
    }
    let pf = (ctx.field.in_field && ctx.field.in_result)
        .then(|| {
            let cmd = ctx.field.instr.trim();
            if cmd.eq_ignore_ascii_case("PAGE") {
                Some(PAGE_FIELD_TOKEN.to_string())
            } else if cmd.eq_ignore_ascii_case("NUMPAGES") {
                Some("\u{E000}NUMPAGES\u{E001}".to_string())
            } else {
                None
            }
        })
        .flatten();
    let ascii = r_def
        .font_family
        .clone()
        .or_else(|| r_def.h_ansi_font.clone())
        .unwrap_or_else(|| ctx.base_style.font_family.clone());
    let st = build_run_style(&r_def, ctx.base_style, &ascii, pf, ctx.meta.bdo.clone());
    for seg in segs {
        match seg {
            RunSeg::PageBreak => out.push(DocxRun {
                text: PAGE_BREAK_SENTINEL.to_string(),
                style: ctx.base_style.clone(),
                hyperlink: None,
                tooltip: None,
                bookmarks: None,
                footnote_ref_id: None,
                endnote_ref_id: None,
            }),
            RunSeg::FootnoteRef { id, custom } => {
                out.push(make_note_ref_run(id, custom, false, ctx.base_style));
            }
            RunSeg::EndnoteRef { id, custom } => {
                out.push(make_note_ref_run(id, custom, true, ctx.base_style));
            }
            RunSeg::Text(text) => {
                if *ctx.run_count >= ctx.max_runs {
                    push_unique_warning(
                        ctx.warnings,
                        format!(
                            "DOCX exceeded text run limit ({}) and truncated remaining runs.",
                            ctx.max_runs
                        ),
                    );
                    continue;
                }
                *ctx.run_count += 1;
                push_split_runs(
                    out,
                    &text,
                    &st,
                    &ascii,
                    r_def.h_ansi_font.as_deref(),
                    r_def.east_asia_font.as_deref(),
                    |t, s| make_run(t, s, &mut ctx.meta),
                );
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn parse_para_inline_runs(
    p_body: &str,
    eff: &DocxStyleDef,
    base_style: &DocxRunStyle,
    styles: &ParsedStyles,
    rels: &HashMap<String, SheetRel>,
    run_count: &mut usize,
    max_runs: usize,
    warnings: &mut Vec<String>,
) -> Vec<DocxRun> {
    let mut out = Vec::new();
    let mut ctx = InlineWalkCtx {
        eff,
        base_style,
        styles,
        rels,
        run_count,
        max_runs,
        warnings,
        meta: RunMeta::default(),
        field: FieldState::default(),
        decode_budget: 0,
    };
    walk_inline(p_body, &mut ctx, &mut out);
    out
}
