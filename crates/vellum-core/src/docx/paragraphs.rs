//! DOCX paragraph, revision, AlternateContent parser (#3890, #3892).

mod blocks;
mod boxes;
mod drawing;
mod fields;
mod ruby;
mod run;
mod walk;

use std::collections::HashMap;

use crate::docx::numbering::DocxNumbering;
pub use crate::docx::para_text::{strip_alternate_content, strip_deleted_revisions};
use crate::docx::paragraphs::blocks::Content;
pub(crate) use crate::docx::paragraphs::blocks::parse_paragraph_blocks;
pub(crate) use crate::docx::paragraphs::boxes::open_table_boxes;
use crate::docx::paragraphs::walk::{Segment, Walker};
use crate::docx::styles::{
    DocxStyleDef, ParsedStyles, compute_line_height_for_font, finalize_tabs, parse_ppr_style,
    parse_rpr_style, parse_toggle, relative_pts, resolve_style_with_table, run_style,
    strip_prop_changes, w_attr,
};
use crate::docx::types::{DocxParagraph, DocxRun};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::find_attr;

pub const DOCX_MAX_RUNS: usize = 200_000;

pub(crate) struct DocxParaEnv<'a> {
    pub styles: &'a ParsedStyles,
    pub table_style: Option<&'a DocxStyleDef>,
    pub numbering: &'a mut DocxNumbering,
    pub rels: &'a HashMap<String, SheetRel>,
    pub num_rels: Option<&'a HashMap<String, SheetRel>>,
    pub existing_media: Option<&'a [String]>,
    pub auto_space_pt: f64,
    pub run_count: &'a mut usize,
    pub max_runs: usize,
    pub warnings: &'a mut Vec<String>,
}

pub(crate) fn parse_paragraph_xml_with_rels(
    p_xml: &str,
    styles: &ParsedStyles,
    numbering: &mut DocxNumbering,
    rels: &HashMap<String, SheetRel>,
    run_count: &mut usize,
    max_runs: usize,
) -> DocxParagraph {
    let mut warnings = Vec::new();
    let mut env = DocxParaEnv {
        styles,
        table_style: None,
        numbering,
        rels,
        num_rels: None,
        existing_media: None,
        auto_space_pt: 14.0,
        run_count,
        max_runs,
        warnings: &mut warnings,
    };
    parse_paragraph_xml_full(p_xml, &mut env)
}

/// The content of the first `tag` element of a fragment.
pub(crate) fn child_body<'a>(xml: &'a str, tag: &str) -> &'a str {
    let first = find_tag_blocks(xml, tag).into_iter().next();
    first.map_or("", |block| split_block(block).1)
}

/// The paragraph with all its runs, for places that hold no other blocks. Page breaks are left out.
pub(crate) fn parse_paragraph_xml_full(p_xml: &str, env: &mut DocxParaEnv<'_>) -> DocxParagraph {
    let (mut paragraph, content) = paragraph_parts(p_xml, env, Vec::new());
    let runs = content
        .segments
        .into_iter()
        .filter_map(|segment| match segment {
            Segment::Runs(runs) => Some(runs),
            Segment::PageBreak => None,
        });
    paragraph.runs = runs.flatten().collect::<Vec<DocxRun>>();
    paragraph
}

/// The `w:pPr` of the paragraph itself, not one of a text box inside it.
fn own_properties(p_body: &str) -> &str {
    let drawing = ["<w:drawing", "<w:pict", "<w:object"];
    let end = drawing.iter().filter_map(|tag| p_body.find(tag)).min();
    child_body(&p_body[..end.unwrap_or(p_body.len())], "pPr")
}

/// `m:oMathPara` aligns itself, centered by default (#2652).
fn equation_align(p_body: &str) -> Option<String> {
    let equation = find_tag_blocks(p_body, "oMathPara").into_iter().next()?;
    let props = child_body(equation, "oMathParaPr");
    let jc = find_tag_blocks(props, "jc").into_iter().next();
    let value = jc.and_then(|b| find_attr(split_block(b).0, "m:val"));
    let side = value.filter(|v| matches!(*v, "left" | "right"));
    Some(side.unwrap_or("center").to_string())
}

/// Flags that matter only when they are on.
fn eff_flag(flag: Option<bool>) -> Option<bool> {
    flag.filter(|on| *on)
}

/// Word outline levels are zero-based. Level 9 explicitly marks body text.
fn direct_heading_level(ppr: &str, fallback: Option<usize>) -> Option<usize> {
    let block = find_tag_blocks(ppr, "outlineLvl").into_iter().next();
    let level = block.and_then(|b| w_attr(split_block(b).0, "val")?.parse::<usize>().ok());
    match level {
        Some(9) => None,
        Some(n) if n < 9 => Some(n + 1),
        _ => fallback,
    }
}

#[allow(clippy::too_many_lines)]
fn paragraph_parts(
    p_xml: &str,
    env: &mut DocxParaEnv<'_>,
    bookmarks: Vec<String>,
) -> (DocxParagraph, Content) {
    let cleaned_ac = strip_alternate_content(p_xml);
    // Detect tracked paragraph-mark deletion BEFORE stripping `<w:del>` blocks (#2828, #2837).
    let raw_ppr = own_properties(split_block(&cleaned_ac).1);
    let raw_ppr_no_chg = strip_prop_changes(raw_ppr);
    let deleted_mark = find_tag_blocks(&raw_ppr_no_chg, "rPr")
        .into_iter()
        .next()
        .is_some_and(|b| !find_tag_blocks(split_block(b).1, "del").is_empty());
    let cleaned = strip_deleted_revisions(&cleaned_ac);
    let p_body = split_block(&cleaned).1;
    let ppr_no_chg = strip_prop_changes(own_properties(p_body));
    let mark_xml = find_tag_blocks(&ppr_no_chg, "rPr")
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).1);
    let mark_rpr = parse_rpr_style(mark_xml);
    let style_id = find_tag_blocks(&ppr_no_chg, "pStyle")
        .into_iter()
        .next()
        .and_then(|b| w_attr(split_block(b).0, "val").map(str::to_string))
        .or_else(|| env.styles.default_para_style.clone());
    let inherited = resolve_style_with_table(env.styles, style_id.as_deref(), env.table_style);
    let mut direct = parse_ppr_style(&ppr_no_chg);
    if direct.align.is_none() {
        direct.align = equation_align(p_body);
    }
    let mut eff = inherited.clone();
    eff.apply_over(&direct);

    // The font an empty paragraph falls back to does not come from the style of its table.
    let mut eff_mark = resolve_style_with_table(env.styles, style_id.as_deref(), None);
    eff_mark.apply_rpr_over(&mark_rpr);
    let hidden_mark = eff_mark.vanish == Some(true);
    let default_font_size = mark_rpr.font_size.or(inherited.font_size).unwrap_or(10.0);
    let default_font_family = run_style(&eff_mark).font_family;

    let num_id = direct.num_id.as_deref().or(inherited.num_id.as_deref());
    let ilvl = direct.ilvl.or(inherited.ilvl).unwrap_or(0);
    let list = num_id
        .filter(|id| *id != "0" && !hidden_mark && !deleted_mark)
        .map_or_default(|id| {
            let mark = env
                .numbering
                .marker_style(id, ilvl, mark_xml, &inherited, env.styles);
            env.numbering
                .next_marker_full(id, ilvl, mark, env.num_rels, env.existing_media)
        });

    let lh = compute_line_height_for_font(
        default_font_size,
        eff.line_spacing.as_ref(),
        eff.font_family.as_deref().or(eff.east_asia_font.as_deref()),
    );
    let space = |d_tw: Option<f64>,
                 d_ln: Option<i64>,
                 d_auto: Option<bool>,
                 i_tw: Option<f64>,
                 i_ln: Option<i64>,
                 i_auto: Option<bool>|
     -> Option<f64> {
        let auto = d_auto.or_else(|| {
            (d_ln.is_none() && d_tw.is_none())
                .then_some(i_auto)
                .flatten()
        });
        if auto == Some(true) {
            return Some(env.auto_space_pt);
        }
        if let Some(pt) = relative_pts(d_ln, lh) {
            return Some(pt);
        }
        if d_tw.is_some() {
            return d_tw;
        }
        if d_ln.is_none()
            && let Some(pt) = relative_pts(i_ln, lh)
        {
            return Some(pt);
        }
        i_tw
    };
    let space_before = space(
        direct.space_before,
        direct.before_lines,
        direct.before_autospacing,
        inherited.space_before,
        inherited.before_lines,
        inherited.before_autospacing,
    );
    let space_after = space(
        direct.space_after,
        direct.after_lines,
        direct.after_autospacing,
        inherited.space_after,
        inherited.after_lines,
        inherited.after_autospacing,
    );

    let indent_left = relative_pts(
        direct.indent_left_chars.or_else(|| {
            direct
                .indent_left
                .is_none()
                .then_some(inherited.indent_left_chars)
                .flatten()
        }),
        default_font_size,
    )
    .or(direct.indent_left)
    .or(list.indent_left)
    .or(inherited.indent_left)
    .unwrap_or(0.0);
    let indent_right = relative_pts(
        direct.indent_right_chars.or_else(|| {
            direct
                .indent_right
                .is_none()
                .then_some(inherited.indent_right_chars)
                .flatten()
        }),
        default_font_size,
    )
    .or(direct.indent_right)
    .or(inherited.indent_right);
    let first_src = if direct.first_line_chars.is_some()
        || direct.hanging_chars.is_some()
        || direct.first_line_indent.is_some()
    {
        &direct
    } else {
        &inherited
    };
    let first_line_indent = relative_pts(first_src.first_line_chars, default_font_size)
        .or_else(|| relative_pts(first_src.hanging_chars, default_font_size).map(|h| -h))
        .or(direct.first_line_indent)
        .or(list.first_line_indent)
        .or(inherited.first_line_indent)
        // Without its marker the first line does not hang.
        .map(|v| if list.hidden { v.max(0.0) } else { v })
        .filter(|v| *v != 0.0);

    // Keep style-inherited vanish on `eff` so child runs honor `#3373`; direct mark vanish is not in `eff`.
    let mut walker = Walker::new(env, &eff);
    walker.bookmarks = bookmarks;
    walker.walk(p_body);
    let content = Content::from_walker(walker);
    let heading_level = direct_heading_level(
        &ppr_no_chg,
        inherited.heading_level.or_else(|| {
            let id = style_id.as_deref()?.to_ascii_lowercase();
            let digits = id.split_once("heading")?.1;
            let len = digits.bytes().take_while(u8::is_ascii_digit).count();
            digits[..len].parse().ok()
        }),
    );
    let bidi = eff_flag(direct.bidi);
    let align = direct
        .align
        .or(inherited.align)
        .unwrap_or_else(|| if bidi.is_some() { "right" } else { "left" }.to_string());
    let tabs = finalize_tabs(&eff.tabs);

    let paragraph = DocxParagraph {
        kind: "paragraph",
        runs: Vec::new(),
        heading_level,
        align,
        style_id,
        indent_left,
        indent_right: indent_right.filter(|v| *v != 0.0),
        first_line_indent,
        tabs,
        space_before: space_before.unwrap_or(0.0),
        space_after: space_after.unwrap_or(0.0),
        default_space_after: space_after.is_none().then_some(true),
        line_spacing: eff.line_spacing,
        keep_next: eff_flag(eff.keep_next),
        keep_lines: eff_flag(eff.keep_lines),
        contextual_spacing: eff_flag(eff.contextual_spacing),
        page_break_before: eff_flag(eff.page_break_before),
        drop_cap: direct.drop_cap,
        frame: direct.frame,
        shading: eff.p_shading.filter(|fill| !fill.is_empty()),
        shading_pattern: eff.p_shading_pattern,
        borders: eff.borders.resolve(),
        list_marker_align: list.align.filter(|_| list.marker.is_some()),
        list_suffix: list.suffix,
        list_marker_style: list.marker_style.filter(|_| list.marker.is_some()),
        list_marker: list.marker,
        list_marker_image: list.pic_bullet,
        hidden_mark: hidden_mark.then_some(true),
        deleted_mark: deleted_mark.then_some(true),
        default_tab_stop_pt: env.styles.default_tab_stop_pt.unwrap_or(36.0),
        default_font_size,
        default_font_family,
        kinsoku: parse_toggle(&ppr_no_chg, "kinsoku").unwrap_or(true),
        bidi,
        auto_space_de: eff.auto_space_de,
        auto_space_dn: eff.auto_space_dn,
        text_alignment: eff.text_alignment,
        suppress_line_numbers: eff.suppress_line_numbers,
        word_wrap: eff.word_wrap,
        widow_control: eff.widow_control,
    };
    (paragraph, content)
}
