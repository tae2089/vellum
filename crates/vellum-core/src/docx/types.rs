//! Serde-serializable DOCX document model matching `DocxParsedDocument` (#3890).

use serde::{Deserialize, Serialize};

pub use crate::docx::inline_types::{
    DocxHeaderFooterBlocks, DocxHeaderFooterSet, DocxLineNumbering,
};
pub use crate::docx::page_types::{
    DocxComment, DocxDocumentModel, DocxFootnote, DocxPageBreak, DocxPageSetup, DocxSectionBreak,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DocxParseError {
    pub code: &'static str,
    pub message: String,
}

impl DocxParseError {
    #[must_use]
    pub fn document_open_failed(message: impl Into<String>) -> Self {
        Self {
            code: "DOCUMENT_OPEN_FAILED",
            message: message.into(),
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxParseOptions {
    pub max_runs: Option<usize>,
    #[serde(default)]
    pub defer_media: bool,
}

pub use crate::docx::inline_types::{
    DocxBorderEdge, DocxChartRef, DocxImageBlock, DocxInlineMedia, DocxParagraphBorders,
    DocxPictureStyle, DocxRuby,
};

use crate::docx::math::DocxMathItem;
use crate::docx::run_effects::{
    DocxDirectionOverride, DocxDropCap, DocxEastAsianLayout, DocxLineSpacing, DocxParagraphFrame,
    DocxShadingPattern,
};
use crate::docx::shapes::DocxShapeBlock;
pub use crate::docx::styles::text_paint::{DocxGlow, DocxTextGradient};
pub use crate::docx::table_types::{
    DocxCellMargins, DocxNestedTable, DocxRowHeight, DocxTable, DocxTableBorderSide,
    DocxTableBorders, DocxTableCell,
};

pub(crate) const DEFAULT_DOCX_TEXT_COLOR: &str = "#111827";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DocxRunColorSource {
    Explicit,
    Shape,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(clippy::struct_excessive_bools)]
pub struct DocxRunStyle {
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub double_strike: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub underline_style: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub underline_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub emphasis_mark: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outline: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub emboss: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub imprint: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shadow: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kern_from_pt: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fit_width_pt: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_fill_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_gradient: Option<DocxTextGradient>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub glow: Option<DocxGlow>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub char_spacing_pt: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub char_scale_pct: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position_pt: Option<f64>,
    pub font_size: f64,
    pub color: String,
    /// Resolves ambiguity when an authored color equals the default, or comes from a shape.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color_source: Option<DocxRunColorSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_lit: Option<bool>,
    pub highlight: Option<String>,
    pub font_family: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub east_asia_font_family: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_field: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inline: Option<DocxInlineMedia>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ruby: Option<DocxRuby>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub math: Option<Vec<DocxMathItem>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shading: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shading_pattern: Option<DocxShadingPattern>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_border: Option<DocxBorderEdge>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub direction_override: Option<DocxDirectionOverride>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub east_asian_layout: Option<DocxEastAsianLayout>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vert_align: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub caps: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub small_caps: Option<bool>,
}

impl DocxRunStyle {
    pub(crate) fn uses_automatic_color(&self) -> bool {
        self.color_source.is_none()
            && (self.color.is_empty() || self.color.eq_ignore_ascii_case(DEFAULT_DOCX_TEXT_COLOR))
    }
}

impl Default for DocxRunStyle {
    fn default() -> Self {
        Self {
            bold: false,
            italic: false,
            underline: false,
            strike: false,
            double_strike: None,
            underline_style: None,
            underline_color: None,
            emphasis_mark: None,
            outline: None,
            emboss: None,
            imprint: None,
            shadow: None,
            kern_from_pt: None,
            fit_width_pt: None,
            text_fill_color: None,
            text_gradient: None,
            glow: None,
            char_spacing_pt: None,
            char_scale_pct: None,
            position_pt: None,
            font_size: 10.0,
            color: DEFAULT_DOCX_TEXT_COLOR.to_string(),
            color_source: None,
            page_lit: None,
            highlight: None,
            font_family: "sans-serif".to_string(),
            east_asia_font_family: None,
            page_field: None,
            inline: None,
            ruby: None,
            math: None,
            shading: None,
            shading_pattern: None,
            text_border: None,
            direction_override: None,
            east_asian_layout: None,
            vert_align: None,
            caps: None,
            small_caps: None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxRun {
    pub text: String,
    pub style: DocxRunStyle,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hyperlink: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tooltip: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bookmarks: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub footnote_ref_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub endnote_ref_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxTabStop {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bar: Option<bool>,
    pub pos_pt: f64,
    pub align: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub leader: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxParagraph {
    pub kind: &'static str,
    pub runs: Vec<DocxRun>,
    pub heading_level: Option<usize>,
    pub align: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub style_id: Option<String>,
    pub indent_left: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub indent_right: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_line_indent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tabs: Option<Vec<DocxTabStop>>,
    pub space_before: f64,
    pub space_after: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_space_after: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_spacing: Option<DocxLineSpacing>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keep_next: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keep_lines: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub contextual_spacing: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_break_before: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub drop_cap: Option<DocxDropCap>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frame: Option<DocxParagraphFrame>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shading: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shading_pattern: Option<DocxShadingPattern>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub borders: Option<DocxParagraphBorders>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub list_marker: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub list_marker_style: Option<DocxRunStyle>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub list_marker_image: Option<DocxImageBlock>,
    #[serde(skip_serializing)]
    pub hidden_mark: Option<bool>,
    #[serde(skip_serializing)]
    pub deleted_mark: Option<bool>,
    pub default_tab_stop_pt: f64,
    pub default_font_size: f64,
    pub default_font_family: String,
    pub kinsoku: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bidi: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "autoSpaceDE")]
    pub auto_space_de: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "autoSpaceDN")]
    pub auto_space_dn: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_alignment: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub suppress_line_numbers: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub list_suffix: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub list_marker_align: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub word_wrap: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub widow_control: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
#[allow(clippy::large_enum_variant)]
pub enum DocxBlock {
    Paragraph(DocxParagraph),
    Table(Box<DocxTable>),
    Image(DocxImageBlock),
    Shape(Box<DocxShapeBlock>),
    Chart(DocxChartRef),
    PageBreak(DocxPageBreak),
    SectionBreak(DocxSectionBreak),
}
