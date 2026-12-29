//! DOCX paragraph, revision, AlternateContent parser (#3890, #3892).

use std::collections::HashMap;

use crate::docx::numbering::DocxNumbering;
use crate::docx::para_runs::parse_para_inline_runs;
pub(crate) use crate::docx::para_text::{direct_inline_children, extract_run_text};
pub use crate::docx::para_text::{strip_alternate_content, strip_deleted_revisions};
use crate::docx::styles::{
    DocxStyleDef, ParsedStyles, compute_line_height, finalize_tabs, parse_ppr_style,
    parse_rpr_style, relative_pts, resolve_style_with_table, strip_prop_changes, w_attr,
};
use crate::docx::types::{DocxParagraph, DocxRunStyle};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;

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

#[allow(clippy::too_many_lines)]
pub(crate) fn parse_paragraph_xml_full(p_xml: &str, env: &mut DocxParaEnv<'_>) -> DocxParagraph {
    let cleaned_ac = strip_alternate_content(p_xml);
    // Detect tracked paragraph-mark deletion BEFORE stripping `<w:del>` blocks (#2828, #2837).
    let raw_ppr = find_tag_blocks(split_block(&cleaned_ac).1, "pPr")
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).1);
    let raw_ppr_no_chg = strip_prop_changes(raw_ppr);
    let deleted_mark = find_tag_blocks(&raw_ppr_no_chg, "rPr")
        .into_iter()
        .next()
        .is_some_and(|b| !find_tag_blocks(split_block(b).1, "del").is_empty());
    let cleaned = strip_deleted_revisions(&cleaned_ac);
    let p_body = split_block(&cleaned).1;
    let ppr_raw = find_tag_blocks(p_body, "pPr")
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).1);
    let ppr_no_chg = strip_prop_changes(ppr_raw);
    let mark_rpr = find_tag_blocks(&ppr_no_chg, "rPr")
        .into_iter()
        .next()
        .map_or_else(DocxStyleDef::default, |b| parse_rpr_style(split_block(b).1));
    let style_id = find_tag_blocks(&ppr_no_chg, "pStyle")
        .into_iter()
        .next()
        .and_then(|b| w_attr(split_block(b).0, "val").map(str::to_string))
        .or_else(|| env.styles.default_para_style.clone());
    let inherited = resolve_style_with_table(env.styles, style_id.as_deref(), env.table_style);
    let direct = parse_ppr_style(&ppr_no_chg);
    let mut eff = inherited.clone();
    eff.apply_over(&direct);

    let mut eff_mark = inherited.clone();
    eff_mark.apply_rpr_over(&mark_rpr);
    let hidden_mark = eff_mark.vanish == Some(true);
    let default_font_size = mark_rpr.font_size.or(inherited.font_size).unwrap_or(10.0);
    let base_font_family = eff
        .font_family
        .clone()
        .or_else(|| eff.h_ansi_font.clone())
        .unwrap_or_else(|| "sans-serif".to_string());
    let default_font_family = eff_mark
        .font_family
        .clone()
        .or_else(|| eff_mark.h_ansi_font.clone())
        .or_else(|| eff_mark.east_asia_font.clone())
        .unwrap_or_else(|| base_font_family.clone());
    let base_style = DocxRunStyle {
        bold: eff.bold.unwrap_or(false),
        italic: eff.italic.unwrap_or(false),
        underline: eff.underline.unwrap_or(false),
        underline_style: eff.underline_style.clone(),
        underline_color: eff.underline_color.clone(),
        strike: eff.strike.unwrap_or(false),
        double_strike: eff.double_strike,
        emphasis_mark: eff.emphasis_mark.clone(),
        outline: eff.outline,
        char_spacing_pt: eff.char_spacing_pt,
        char_scale_pct: eff.char_scale_pct,
        position_pt: eff.position_pt,
        font_size: eff.font_size.unwrap_or(10.0),
        color: eff.color.clone().unwrap_or_else(|| "#111827".to_string()),
        page_lit: None,
        highlight: eff.highlight.clone(),
        font_family: base_font_family,
        east_asia_font_family: None,
        page_field: None,
        inline: None,
        ruby: None,
        math: None,
        shading: eff.shading.clone(),
        shading_pattern: eff.shading_pattern.clone(),
        text_border: eff.text_border.clone(),
        direction_override: None,
        east_asian_layout: eff.east_asian_layout.clone(),
        vert_align: eff.vert_align.clone(),
        caps: eff.caps,
        small_caps: eff.small_caps,
    };

    let mut list_marker = None;
    let mut list_marker_style = None;
    let mut list_marker_image = None;
    let mut list_indent = None;
    let mut list_first_line = None;
    let num_id = direct.num_id.as_deref().or(inherited.num_id.as_deref());
    let ilvl = direct.ilvl.or(inherited.ilvl).unwrap_or(0);
    if !hidden_mark
        && !deleted_mark
        && let Some(nid) = num_id
        && nid != "0"
        && let Some(out) = env.numbering.next_marker_full(
            nid,
            ilvl,
            &mark_rpr,
            &base_style,
            env.num_rels,
            env.existing_media,
        )
    {
        list_marker = out.marker;
        list_marker_style = out.marker_style;
        list_marker_image = out.pic_bullet;
        list_indent = out.indent_left;
        list_first_line = out.first_line_indent;
    }

    let lh = compute_line_height(default_font_size, eff.line_spacing.as_ref());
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
    .or_else(|| {
        // Explicit paragraph style indent beats table-style default, but list level beats table style (#3712).
        if style_id.is_some()
            && let Some(ps) = env.styles.styles.get(style_id.as_deref().unwrap_or(""))
            && ps.indent_left.is_some()
        {
            ps.indent_left
        } else {
            list_indent.or(inherited.indent_left)
        }
    })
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
        .or(list_first_line)
        .or(inherited.first_line_indent);

    // Keep style-inherited vanish on `eff` so child runs honor `#3373`; direct mark vanish is not in `eff`.
    let runs = parse_para_inline_runs(
        p_body,
        &eff,
        &base_style,
        env.styles,
        env.rels,
        env.run_count,
        env.max_runs,
        env.warnings,
    );
    let heading_level = eff.outline_lvl.map(|l| l + 1).or_else(|| {
        style_id
            .as_deref()
            .and_then(|s| s.strip_prefix("Heading"))
            .and_then(|n| n.parse::<usize>().ok())
            .filter(|l| (1..=6).contains(l))
    });
    let tabs = finalize_tabs(&eff.tabs);

    DocxParagraph {
        kind: "paragraph",
        runs,
        heading_level,
        align: eff.align.unwrap_or_else(|| "left".to_string()),
        style_id,
        indent_left,
        indent_right,
        first_line_indent,
        tabs,
        space_before: space_before.unwrap_or(0.0),
        space_after: space_after.unwrap_or(0.0),
        default_space_after: space_after.is_none().then_some(true),
        line_spacing: eff.line_spacing,
        keep_next: eff.keep_next,
        keep_lines: eff.keep_lines,
        contextual_spacing: eff.contextual_spacing,
        page_break_before: eff.page_break_before,
        drop_cap: eff.drop_cap,
        frame: eff.frame,
        shading: eff.p_shading,
        shading_pattern: eff.p_shading_pattern,
        borders: eff.borders,
        list_marker,
        list_marker_style,
        list_marker_image,
        hidden_mark: hidden_mark.then_some(true),
        deleted_mark: deleted_mark.then_some(true),
        default_tab_stop_pt: 36.0,
        default_font_size,
        default_font_family,
        kinsoku: true,
        word_wrap: eff.word_wrap,
        widow_control: eff.widow_control,
    }
}
