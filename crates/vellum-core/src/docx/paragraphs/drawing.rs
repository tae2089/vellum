//! Places the drawings of a run: on its line, or as blocks of their own (#2658, #3431, #3722).

use crate::docx::inline_types::DocxChartRef;
use crate::docx::media::{parse_drawing_image, parse_vml_image};
use crate::docx::numbering::DocxNumbering;
use crate::docx::paragraphs::walk::{RunStyle, Segment, Walker};
use crate::docx::shapes::{parse_anchor, parse_drawing_shapes};
use crate::docx::types::{DocxBlock, DocxImageBlock, DocxInlineMedia, DocxRun};
use crate::xlsx::drawing_anchor::tags;
use crate::xml_stream::find_attr;

pub(super) const EMU_PER_PT: f64 = 12_700.0;

fn is_absolute(xml: &str) -> bool {
    xml.split("position:")
        .skip(1)
        .any(|rest| rest.trim_start().starts_with("absolute"))
}

impl Walker<'_, '_> {
    pub fn drawing(&mut self, xml: &str, run: &RunStyle) {
        if xml.contains("<dgm:relIds") {
            self.push_text("[Unsupported SmartArt]", run, &run.style);
            return;
        }
        // A group or a text box is read as a whole: a picture inside must not stand for all of it.
        let whole = xml.contains("<wpg:wgp") || xml.contains("<wps:txbx");
        let mut found = if whole { self.shape(xml) } else { None };
        if found.is_none() {
            found = self.picture(xml).map(DocxInlineMedia::Image);
        }
        if found.is_none() && !whole {
            found = self.shape(xml);
        }
        let page_break = |s: &Segment| matches!(s, Segment::PageBreak);
        let after_break = self.segments.iter().any(page_break);
        if let Some(chart) = self.chart(xml) {
            self.extras.push((after_break, DocxBlock::Chart(chart)));
        }
        let Some(media) = found else {
            self.warn_legacy(xml);
            return;
        };
        let drawing_ml = xml.contains("<w:drawing") || xml.contains("<wp:");
        let is_image = matches!(media, DocxInlineMedia::Image(_));
        let on_line = if drawing_ml {
            xml.contains("<wp:inline")
        } else {
            is_image && xml.contains("<v:shape") && !is_absolute(xml)
        };
        if !on_line {
            let block = match media {
                DocxInlineMedia::Image(image) => DocxBlock::Image(image),
                DocxInlineMedia::Shape(shape) => DocxBlock::Shape(shape),
            };
            self.extras.push((after_break, block));
        } else if self.may_add() {
            let mut style = run.style.clone();
            style.inline = Some(media);
            self.push(DocxRun {
                style,
                ..DocxRun::default()
            });
        }
    }

    fn shape(&mut self, xml: &str) -> Option<DocxInlineMedia> {
        // Text boxes number their lists on their own.
        let mut numbering = DocxNumbering::default();
        let shapes = parse_drawing_shapes(
            xml,
            self.env.styles,
            &mut numbering,
            self.env.rels,
            self.env.run_count,
            self.env.max_runs,
        );
        let shape = shapes.into_iter().next()?;
        Some(DocxInlineMedia::Shape(Box::new(shape)))
    }

    fn picture(&mut self, xml: &str) -> Option<DocxImageBlock> {
        let rels = self.env.rels;
        let mut image = parse_drawing_image(xml, rels).or_else(|| parse_vml_image(xml, rels))?;
        if self.link.is_some() {
            let style = image.picture_style.get_or_insert_default();
            if style.href.is_none() {
                style.href.clone_from(&self.link);
            }
        }
        Some(image)
    }

    /// Names the part of a chart; its XML is read later, together with the other parts.
    fn chart(&self, xml: &str) -> Option<DocxChartRef> {
        let (_, tag) = tags(xml).find(|(_, tag)| tag.name == "c:chart")?;
        let rel = self.env.rels.get(find_attr(tag.attrs, "r:id")?)?;
        let extent = tags(xml).find(|(_, tag)| tag.name == "wp:extent");
        let size = |key, fallback: f64| {
            let emu = extent.as_ref().and_then(|(_, tag)| {
                let value = find_attr(tag.attrs, key)?.parse::<f64>().ok()?;
                (value.is_finite() && value > 0.0).then_some(value / EMU_PER_PT)
            });
            emu.unwrap_or(fallback)
        };
        (!rel.is_external).then(|| DocxChartRef {
            kind: "chart",
            width_pt: size("cx", 280.0),
            height_pt: size("cy", 160.0),
            chart_xml: String::new(),
            chart_path: Some(rel.target.clone()),
            align: None,
            anchor: parse_anchor(xml),
        })
    }

    fn warn_legacy(&mut self, xml: &str) {
        let read = ["textpath", "txbxContent", "o:hr=", "<w:drawing"];
        if xml.contains("<w:pict") && !read.iter().any(|part| xml.contains(part)) {
            self.warn("Unsupported legacy VML picture omitted.".to_string());
        }
    }
}
