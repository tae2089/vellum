//! PPTX rich text, paragraph layout, bullets/autonum, body props, and hyperlinks (#3884).

use std::collections::HashMap;

use crate::pptx::bullets::{
    PptxLevelStyle, UNRESOLVED_BLIP_WARNING, UNSUPPORTED_MATH_WARNING, apply_level_map,
    format_omml_plain, map_symbol_bullet_char, parse_lst_style, parse_ppr_style,
};
use crate::pptx::shapes::MasterTxStyles;
pub(crate) use crate::pptx::text_props::parse_body_props;
use crate::pptx::text_props::{
    format_autonum, parse_line_spacing, parse_spacing, parse_tab_stops, parse_typeface,
    resolve_hlink,
};
use crate::pptx::theme::{PptxThemeColors, resolve_drawing_color, split_block};
use crate::pptx::types::{PptxParagraph, PptxRun};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::{decode_entities_bounded, find_attr};

#[allow(clippy::too_many_arguments)]
fn push_run(
    runs: &mut Vec<PptxRun>,
    full_text: &mut String,
    r_blk: &str,
    text_override: Option<String>,
    eff: &PptxLevelStyle,
    fallback_fs: f64,
    fallback_bold: bool,
    fallback_color: &str,
    theme: &PptxThemeColors,
    rels: &HashMap<String, SheetRel>,
    budget: &mut usize,
) {
    let r_body = split_block(r_blk).1;
    let text = if let Some(t) = text_override {
        t
    } else {
        let t_raw = find_tag_blocks(r_body, "t")
            .into_iter()
            .next()
            .map_or("", |b| split_block(b).1);
        decode_entities_bounded(t_raw, budget).unwrap_or_else(|_| t_raw.to_string())
    };
    if text.is_empty() {
        return;
    }
    let (rpr_attrs, rpr_body) = find_tag_blocks(r_body, "rPr")
        .into_iter()
        .next()
        .map_or(("", ""), split_block);
    let (hyperlink, dest_slide_path) = resolve_hlink(rpr_body, rels);
    let is_link = hyperlink.is_some() || dest_slide_path.is_some();
    let font_size = find_attr(rpr_attrs, "sz")
        .and_then(|s| s.parse::<f64>().ok())
        .map_or(eff.font_size.unwrap_or(fallback_fs), |sz| sz / 100.0);
    let bold = find_attr(rpr_attrs, "b").map_or(eff.bold.unwrap_or(fallback_bold), |b| {
        b == "1" || b == "true"
    });
    let italic = find_attr(rpr_attrs, "i")
        .map(|v| v == "1" || v == "true")
        .or(eff.italic)
        .filter(|b| *b);
    let underline = find_attr(rpr_attrs, "u").map_or_else(
        || is_link.then_some(true),
        |u| (u != "none").then_some(true),
    );
    let strike = find_attr(rpr_attrs, "strike")
        .is_some_and(|v| v != "noStrike")
        .then_some(true);
    let baseline = find_attr(rpr_attrs, "baseline")
        .and_then(|v| v.parse::<f64>().ok())
        .filter(|v| *v != 0.0);
    let font_family = parse_typeface(rpr_body, "latin", theme).or_else(|| eff.font_family.clone());
    let east_asia_font =
        parse_typeface(rpr_body, "ea", theme).or_else(|| eff.east_asia_font.clone());
    let cs_font = parse_typeface(rpr_body, "cs", theme).or_else(|| eff.cs_font.clone());
    let color = resolve_drawing_color(rpr_body, theme).unwrap_or_else(|| {
        if is_link {
            "#2563eb".to_string()
        } else {
            eff.color
                .clone()
                .unwrap_or_else(|| fallback_color.to_string())
        }
    });
    full_text.push_str(&text);
    runs.push(PptxRun {
        text,
        font_size,
        bold,
        italic,
        underline,
        strike,
        baseline,
        font_family,
        east_asia_font,
        cs_font,
        color,
        hyperlink,
        dest_slide_path,
        dest_slide_index: None,
    });
}

#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
pub(crate) fn parse_rich_paragraphs(
    sp_body: &str,
    theme: &PptxThemeColors,
    ph_type: Option<&str>,
    ph_idx: Option<&str>,
    tx_styles: &MasterTxStyles,
    font_ref_color: Option<&str>,
    rels: &HashMap<String, SheetRel>,
    slide_number: usize,
) -> Vec<PptxParagraph> {
    let Some(tx_body) = find_tag_blocks(sp_body, "txBody").into_iter().next() else {
        return Vec::new();
    };
    let tx_inner = split_block(tx_body).1;
    let is_title = matches!(ph_type, Some("title" | "ctrtitle"));
    let is_body = matches!(ph_type, Some("body" | "subtitle")) || ph_idx.is_some();
    let def = if is_title {
        &tx_styles.title
    } else if is_body {
        &tx_styles.body
    } else {
        &tx_styles.other
    };
    let master_levels = if is_title {
        &tx_styles.title_levels
    } else if is_body {
        &tx_styles.body_levels
    } else {
        &tx_styles.other_levels
    };
    let shape_levels = find_tag_blocks(tx_inner, "lstStyle")
        .into_iter()
        .next()
        .map_or_else(HashMap::new, |ls| {
            parse_lst_style(split_block(ls).1, theme, rels)
        });
    let fallback_color = font_ref_color.unwrap_or(def.color.as_str());

    let mut out = Vec::new();
    let mut budget = 0usize;
    let mut auto_counters: HashMap<(usize, String), usize> = HashMap::new();

    for p_blk in find_tag_blocks(tx_inner, "p") {
        let p_body = split_block(p_blk).1;
        let (ppr_attrs, ppr_body) = find_tag_blocks(p_body, "pPr")
            .into_iter()
            .next()
            .map_or(("", ""), split_block);
        let lvl_raw = find_attr(ppr_attrs, "lvl")
            .and_then(|v| v.parse::<i8>().ok())
            .unwrap_or(0)
            .clamp(0, 8);
        let lvl = usize::try_from(lvl_raw).unwrap_or(0);
        let mut eff = PptxLevelStyle::default();
        apply_level_map(&mut eff, &tx_styles.default_levels, lvl_raw);
        apply_level_map(&mut eff, master_levels, lvl_raw);
        apply_level_map(&mut eff, &shape_levels, lvl_raw);
        eff.merge_from(&parse_ppr_style(ppr_attrs, ppr_body, theme, rels));

        let align = eff.align.clone().unwrap_or_else(|| "left".to_string());
        let margin_left = eff.margin_left;
        let indent = eff.indent;
        let rtl = find_attr(ppr_attrs, "rtl")
            .is_some_and(|v| v == "1" || v == "true")
            .then_some(true);
        let (line_spacing_pct, line_spacing_pts) = parse_line_spacing(ppr_body);
        let space_before = parse_spacing(ppr_body, "spcBef");
        let space_after = parse_spacing(ppr_body, "spcAft");
        let tab_stops = parse_tab_stops(ppr_body);

        let mut runs = Vec::new();
        let mut full_text = String::new();
        let mut warning: Option<String> = None;

        for (tag, blk) in crate::docx::paragraphs::direct_inline_children(p_body) {
            match tag {
                "r" => push_run(
                    &mut runs,
                    &mut full_text,
                    blk,
                    None,
                    &eff,
                    def.font_size,
                    def.bold,
                    fallback_color,
                    theme,
                    rels,
                    &mut budget,
                ),
                "br" => {
                    full_text.push('\n');
                    let last = runs.last();
                    runs.push(PptxRun {
                        text: "\n".to_string(),
                        font_size: last
                            .map_or(eff.font_size.unwrap_or(def.font_size), |r| r.font_size),
                        bold: last.is_some_and(|r| r.bold),
                        italic: None,
                        underline: None,
                        strike: None,
                        baseline: None,
                        font_family: None,
                        east_asia_font: None,
                        cs_font: None,
                        color: last.map_or_else(|| fallback_color.to_string(), |r| r.color.clone()),
                        hyperlink: None,
                        dest_slide_path: None,
                        dest_slide_index: None,
                    });
                }
                "tab" => {
                    full_text.push('\t');
                    let last = runs.last();
                    runs.push(PptxRun {
                        text: "\t".to_string(),
                        font_size: last
                            .map_or(eff.font_size.unwrap_or(def.font_size), |r| r.font_size),
                        bold: last.is_some_and(|r| r.bold),
                        italic: None,
                        underline: None,
                        strike: None,
                        baseline: None,
                        font_family: None,
                        east_asia_font: None,
                        cs_font: None,
                        color: last.map_or_else(|| fallback_color.to_string(), |r| r.color.clone()),
                        hyperlink: None,
                        dest_slide_path: None,
                        dest_slide_index: None,
                    });
                }
                "fld" => {
                    let fld_type = find_attr(split_block(blk).0, "type").unwrap_or("");
                    let override_t = fld_type
                        .eq_ignore_ascii_case("slidenum")
                        .then(|| slide_number.to_string());
                    push_run(
                        &mut runs,
                        &mut full_text,
                        blk,
                        override_t,
                        &eff,
                        def.font_size,
                        def.bold,
                        fallback_color,
                        theme,
                        rels,
                        &mut budget,
                    );
                }
                "AlternateContent" => {
                    let inner = split_block(blk).1;
                    let choice_body = find_tag_blocks(inner, "Choice")
                        .into_iter()
                        .next()
                        .map_or("", |c| split_block(c).1);
                    if let Some(math_txt) = format_omml_plain(choice_body, &mut budget) {
                        push_run(
                            &mut runs,
                            &mut full_text,
                            blk,
                            Some(math_txt),
                            &eff,
                            def.font_size,
                            def.bold,
                            fallback_color,
                            theme,
                            rels,
                            &mut budget,
                        );
                    } else if let Some(fb) = find_tag_blocks(inner, "Fallback").into_iter().next() {
                        if choice_body.contains("a14:m") || choice_body.contains("oMath") {
                            warning = Some(UNSUPPORTED_MATH_WARNING.to_string());
                        }
                        for r_blk in find_tag_blocks(split_block(fb).1, "r") {
                            push_run(
                                &mut runs,
                                &mut full_text,
                                r_blk,
                                None,
                                &eff,
                                def.font_size,
                                def.bold,
                                fallback_color,
                                theme,
                                rels,
                                &mut budget,
                            );
                        }
                    }
                }
                _ => {}
            }
        }
        if runs.is_empty() {
            continue;
        }
        let first = &runs[0];
        let mut bullet_image_path = None;
        let list_marker = if eff.bu_none == Some(true) {
            None
        } else if let Some(img_path) = eff.bu_blip_path.clone() {
            bullet_image_path = Some(img_path);
            Some("•".to_string())
        } else if eff.bu_blip_missing {
            warning.get_or_insert_with(|| UNRESOLVED_BLIP_WARNING.to_string());
            Some("•".to_string())
        } else if let Some(raw_ch) = eff.bu_char.as_deref() {
            Some(map_symbol_bullet_char(raw_ch, eff.bu_font.as_deref()))
        } else if let Some((num_type, start_at)) = eff.bu_auto_num.as_ref() {
            let key = (lvl, num_type.clone());
            let entry = auto_counters
                .entry(key)
                .or_insert(start_at.saturating_sub(1));
            *entry += 1;
            Some(format_autonum(num_type, *entry))
        } else {
            None
        };
        let bullet_color = if eff.bu_none == Some(true) {
            None
        } else {
            eff.bu_clr
        };
        let bullet_font_size = if eff.bu_none == Some(true) {
            None
        } else if let Some(pts) = eff.bu_sz_pts {
            Some(pts)
        } else {
            eff.bu_sz_pct
                .map(|pct| (first.font_size * pct * 100.0).round() / 100.0)
        };
        out.push(PptxParagraph {
            text: full_text,
            font_size: first.font_size,
            bold: first.bold,
            color: first.color.clone(),
            align,
            runs: Some(runs),
            list_marker,
            bullet_color,
            bullet_font_size,
            bullet_image_path,
            margin_left,
            indent,
            line_spacing_pct,
            line_spacing_pts,
            space_before,
            space_after,
            tab_stops,
            rtl,
            warning,
        });
    }
    out
}
