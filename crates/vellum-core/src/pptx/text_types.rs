//! Text of PPTX shapes: runs, paragraphs and body properties (#3884).

use serde::Serialize;

use crate::docx::math::DocxMathItem;
use crate::pptx::types::PptxGradientFill;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxTabStop {
    pub pos_pt: f64,
    pub align: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxBoxInsets {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxBodyText {
    pub anchor_center: bool,
    pub rotation: f64,
    pub arch: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rtl_col: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clip: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ellipsis: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upright: Option<bool>,
    /// The written `a:prstTxWarp` preset; the renderer reads `arch`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warp_preset: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PptxRunOutline {
    pub width: f64,
    pub color: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxRunPaint {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub small_caps: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub no_fill: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gradient: Option<PptxGradientFill>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outline: Option<PptxRunOutline>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub underline: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub underline_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub strike: Option<String>,
}

impl PptxRunPaint {
    /// Takes what `own` states.
    pub(crate) fn merge(&mut self, own: &Self) {
        macro_rules! take {
            ($($field:ident),*) => {$(
                if own.$field.is_some() {
                    self.$field.clone_from(&own.$field);
                }
            )*};
        }
        take!(
            small_caps,
            no_fill,
            gradient,
            outline,
            underline,
            underline_color,
            strike
        );
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxRun {
    pub text: String,
    pub font_size: f64,
    pub bold: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub italic: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub underline: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub strike: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub baseline: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font_family: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub east_asia_font: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cs_font: Option<String>,
    pub color: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hyperlink: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dest_slide_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dest_slide_index: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub letter_spacing_pt: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paint: Option<PptxRunPaint>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub highlight_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tooltip: Option<String>,
    /// The stacked form of a formula whose one line reading is `text`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub math: Option<Vec<DocxMathItem>>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxParagraph {
    pub text: String,
    pub font_size: f64,
    pub bold: bool,
    pub color: String,
    pub align: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runs: Option<Vec<PptxRun>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub list_marker: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bullet_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bullet_font_size: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bullet_image_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub margin_left: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub indent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_spacing_pct: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_spacing_pts: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub space_before: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub space_after: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tab_stops: Option<Vec<PptxTabStop>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rtl: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub margin_right: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font_align: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub def_tab_sz: Option<f64>,
}
