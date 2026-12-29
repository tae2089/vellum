//! Effects of shapes the renderers cannot paint (#2449, #3739), and shapes painted like the slide.

use crate::pptx::slide_types::PptxSlide;
use crate::pptx::theme::split_block;
use crate::pptx::types::{PptxSlideBackgroundFill, PptxSlideElement, PptxTextBox};
use crate::xlsx::drawing_anchor::{find_tag_blocks, tags};
use crate::xml_stream::find_attr;

pub(crate) const UNSUPPORTED_EFFECTS_WARNING: &str =
    "Some PPTX shape effects such as shadows, glow, reflection or soft edges are not displayed.";

fn is_line_shape(shape: &str) -> bool {
    let preset = tags(shape).find(|(_, tag)| tag.name == "a:prstGeom");
    preset
        .and_then(|(_, tag)| find_attr(tag.attrs, "prst"))
        .is_some_and(|name| matches!(name, "line" | "lineInv"))
}

fn holds(xml: &str, names: &[&str]) -> bool {
    tags(xml).any(|(_, tag)| names.contains(&tag.name))
}

/// The effects a shape or a picture states for itself, where glow and soft edges are painted.
fn own_effects(shape: &str) -> Option<&str> {
    let props = *find_tag_blocks(shape, "spPr").first()?;
    let mut depth = 0usize;
    for (start, tag) in tags(split_block(props).1) {
        if tag.closing {
            depth = depth.saturating_sub(1);
            continue;
        }
        if depth == 0 && tag.name == "a:effectLst" {
            return find_tag_blocks(&split_block(props).1[start..], "effectLst")
                .first()
                .copied();
        }
        depth += usize::from(!tag.self_closing);
    }
    None
}

pub(crate) fn has_unsupported_effects(xml: &str) -> bool {
    const NEVER: [&str; 2] = ["a:innerShdw", "a:reflection"];
    const SHADOW: [&str; 1] = ["a:outerShdw"];
    const EDGES: [&str; 2] = ["a:glow", "a:softEdge"];
    if !xml.contains("<a:effectLst") {
        return false;
    }
    let lists = find_tag_blocks(xml, "effectLst");
    if lists.iter().any(|list| holds(list, &NEVER)) {
        return true;
    }
    let check_shadow = holds(xml, &SHADOW);
    let check_edges = holds(xml, &EDGES);
    if !check_shadow && !check_edges {
        return false;
    }
    let mut painted_shadows = Vec::new();
    let mut painted_edges = Vec::new();
    for name in ["sp", "pic"] {
        for shape in find_tag_blocks(xml, name) {
            if name == "pic" {
                painted_edges.extend(own_effects(shape).map(str::as_ptr));
            } else if !is_line_shape(shape)
                && let Some(effects) = own_effects(shape)
            {
                painted_shadows.push(effects.as_ptr());
                painted_edges.push(effects.as_ptr());
            }
        }
    }
    lists.iter().any(|list| {
        let ptr = list.as_ptr();
        (check_shadow && holds(list, &SHADOW) && !painted_shadows.contains(&ptr))
            || (check_edges && holds(list, &EDGES) && !painted_edges.contains(&ptr))
    })
}

/// Gives shapes with `useBgFill` the background of the slide they are on (#2576).
pub(crate) fn fill_with_background(slide: &mut PptxSlide, width: f64, height: f64) {
    let fill = PptxSlideBackgroundFill {
        width,
        height,
        color: slide.background_color.clone().unwrap_or_default(),
        gradient: slide.background_gradient.clone(),
        image_path: slide.background_image_path.clone(),
        image_tile: slide.background_image_tile.clone(),
    };
    let set = |shape: &mut PptxTextBox| {
        if let Some(own) = &mut shape.use_slide_background {
            own.clone_from(&fill);
        }
    };
    slide.text_boxes.iter_mut().for_each(set);
    for element in slide.elements.iter_mut().flatten() {
        if let PptxSlideElement::TextBox(shape) = element {
            set(shape);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::has_unsupported_effects;
    use crate::pptx::shapes::paint::shape_paint;
    use crate::pptx::theme::parse_theme_xml;
    use std::collections::HashMap;

    const OUTER_SHDW_SHARP: &str = r#"<a:outerShdw dist="152400" dir="2700000" blurRad="0"><a:srgbClr val="000000"><a:alpha val="50000"/></a:srgbClr></a:outerShdw>"#;
    const OUTER_SHDW_BLUR: &str = r#"<a:outerShdw dist="152400" dir="2700000" blurRad="63500"><a:srgbClr val="000000"><a:alpha val="50000"/></a:srgbClr></a:outerShdw>"#;

    #[test]
    fn direct_shape_outer_shadow_is_parsed_and_suppresses_warning() {
        let theme = parse_theme_xml("");
        let rels = HashMap::new();
        let sharp_body = format!(
            r#"<p:spPr><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="44AA77"/></a:solidFill><a:effectLst>{OUTER_SHDW_SHARP}</a:effectLst></p:spPr>"#
        );
        let blur_body = format!(
            r#"<p:spPr><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="44AA77"/></a:solidFill><a:effectLst>{OUTER_SHDW_BLUR}</a:effectLst></p:spPr>"#
        );
        let sharp = shape_paint(&sharp_body, &theme, &rels, None)
            .shadow
            .expect("sharp shadow");
        assert!((sharp.blur - 0.0).abs() < 1e-6);
        assert!(sharp.offset_x > 8.0 && sharp.offset_y > 8.0);
        let blurred = shape_paint(&blur_body, &theme, &rels, None)
            .shadow
            .expect("blurred shadow");
        assert!((blurred.blur - 5.0).abs() < 1e-6);
        assert!(!has_unsupported_effects(&format!(
            "<p:spTree><p:sp>{sharp_body}</p:sp><p:sp>{blur_body}</p:sp></p:spTree>"
        )));
    }

    #[test]
    fn empty_effect_list_clears_style_shadow_and_unsupported_warnings_remain() {
        let theme_xml = format!(
            "<a:theme><a:themeElements><a:fmtScheme><a:effectStyleLst><a:effectStyle><a:effectLst>{OUTER_SHDW_SHARP}</a:effectLst></a:effectStyle></a:effectStyleLst></a:fmtScheme></a:themeElements></a:theme>"
        );
        let theme = parse_theme_xml(&theme_xml);
        let rels = HashMap::new();
        let with_style = r#"<p:spPr><a:prstGeom prst="rect"/></p:spPr><p:style><a:effectRef idx="1"><a:srgbClr val="000000"/></a:effectRef></p:style>"#;
        assert!(
            shape_paint(with_style, &theme, &rels, None)
                .shadow
                .is_some()
        );
        let cleared = r#"<p:spPr><a:prstGeom prst="rect"/><a:effectLst/></p:spPr><p:style><a:effectRef idx="1"><a:srgbClr val="000000"/></a:effectRef></p:style>"#;
        assert!(shape_paint(cleared, &theme, &rels, None).shadow.is_none());

        let inner = r#"<p:sp><p:spPr><a:prstGeom prst="rect"/><a:effectLst><a:innerShdw/></a:effectLst></p:spPr></p:sp>"#;
        let refl = r#"<p:sp><p:spPr><a:prstGeom prst="rect"/><a:effectLst><a:reflection/></a:effectLst></p:spPr></p:sp>"#;
        let pic_shadow = format!(
            r#"<p:pic><p:spPr><a:prstGeom prst="rect"/><a:effectLst>{OUTER_SHDW_SHARP}</a:effectLst></p:spPr></p:pic>"#
        );
        assert!(has_unsupported_effects(inner));
        assert!(has_unsupported_effects(refl));
        assert!(has_unsupported_effects(&pic_shadow));
    }
}
