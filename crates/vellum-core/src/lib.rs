pub mod annotation;
pub mod binary_diff;
mod cad_text_lines;
mod cms_parse;
pub mod cms_verify;
pub mod compliance;
pub mod content_stream;
pub mod dicom_lut;
pub mod dicom_rle;
pub mod document;
pub mod docx;
mod dxf_advanced;
mod dxf_affine;
mod dxf_hatch;
mod dxf_hatch_fill;
mod dxf_polyline;
mod dxf_spline;
pub mod dxf_stream;
mod dxf_stream_builder;
mod dxf_types;
pub mod history;
pub mod image_ops;
pub mod image_url;
pub mod jpeg_encode;
mod jpeg_tables;
mod mini_regex;
mod mini_regex_parse;
pub mod model3d;
pub mod office;
pub mod ooxml_stream;
mod ooxml_stream_types;
pub mod ooxml_symbols;
pub mod pdf_crypto;
pub mod pdf_gc;
pub mod pdf_hash2b;
pub mod pdf_redact_post;
pub mod pdf_type3_redact;
pub mod pptx;
pub mod pptx_stream;
mod pptx_stream_types;
pub mod search;
mod search_collapse;
pub mod search_index;
pub mod sha256;
mod signature_multi;
mod signature_scan;
pub mod signature_verify;
pub mod tiff_ccitt;
pub mod tiff_dicom;
pub mod tiff_lzw;
pub mod x509;
mod x509_chain;
mod x509_verify;
pub mod xfdf;
mod xfdf_coords;
mod xfdf_import;
mod xfdf_parse;
pub mod xlsx;
mod xlsx_merge_caps;
pub mod xlsx_stream;
mod xlsx_stream_types;
pub mod xml_entities;
pub mod xml_stream;
pub(crate) mod xml_tag_scan;
pub mod zlib_deflate;
pub mod zlib_inflate;

pub use annotation::{Annotation, AnnotationKind, AnnotationStore, Color, Point, Rect};
pub use binary_diff::{
    BinaryDiffError, BinaryVisualDiff, DiffOpKind, TextDiffOp, TextDiffReport, VisualDiffSummary,
    diff_rgba_buffers, diff_text_lines_linear,
};
pub use cms_verify::{CmsVerifyOutcome, verify_cms_signature};
pub use compliance::{
    ComplianceIssue, ComplianceProfile, ComplianceSeverity, PdfComplianceReport,
    validate_pdf_compliance,
};
pub use content_stream::redact_content_stream_text;
pub use document::{DocumentInfo, OutlineItem, PageInfo, Rotation};
pub use dxf_hatch_fill::{
    MAX_DXF_HATCH_COORD, MAX_DXF_HATCH_FILL_ITERATIONS, MAX_DXF_HATCH_FILL_LINES,
    scan_hatch_fill_lines,
};
pub use dxf_stream::{
    DxfPoint, DxfStreamDocument, DxfStreamEntity, DxfStreamError, parse_dxf_stream,
};
pub use history::AnnotationCommand;
pub use image_url::is_safe_annotation_image_data_url;
pub use office::{
    OfficeBlock, OfficeDocumentIr, OfficeFormat, OfficePage, parse_docx_xml, parse_hwpx_xml,
};
pub use ooxml_stream::{
    DocxStreamBlock, DocxStreamDocument, StreamRun, StreamRunStyle, parse_docx_stream_xml,
};
pub use pdf_crypto::{PdfCryptoError, decrypt_aes_cbc, encrypt_aes_cbc, encrypt_rc4};
pub use pdf_gc::{DuplicateStreamMapping, PdfGcReport, analyze_pdf_gc};
pub use pdf_hash2b::compute_hash_2b;
pub use pptx_stream::{
    PptxStreamImage, PptxStreamSlide, PptxStreamTable, PptxStreamTextBox, parse_pptx_stream_xml,
};
pub use search::{SearchQuery, TextMatchRange, search_pages};
pub use search_index::{IndexedSearchQuery, SearchIndex};
pub use signature_verify::{
    PdfSignatureInfo, PdfSignatureReport, verify_pdf_signatures, verify_pdf_signatures_with_options,
};
pub use tiff_dicom::{
    DecodedTiffPage, MediaDecoderError, apply_dicom_lut16_rgba, apply_dicom_lut16_rgba_ex,
    decode_tiff_page,
};
pub use x509::{
    CertificateChainReport, LtvStatus, X509CertificateInfo, evaluate_certificate_chain,
    evaluate_certificate_chain_at, extract_cms_signer_serial, extract_x509_from_pkcs7,
    has_catalog_dss, has_doc_timestamp, order_certificate_chain, parse_asn1_time,
    parse_x509_certificate,
};
pub use xfdf::{
    SkippedXfdfItem, XfdfError, XfdfImportReport, export_xfdf, export_xfdf_with_page_geometry,
    export_xfdf_with_page_sizes, import_xfdf, import_xfdf_with_page_size,
    import_xfdf_with_page_sizes, import_xfdf_with_report,
};
pub use xfdf_coords::PdfPageGeometry;
pub use xlsx_stream::{
    XLSX_MAX_MERGE_SPAN_CELLS, XLSX_MAX_TOTAL_MERGED_CELLS_PER_SHEET, XlsxStreamCell,
    XlsxStreamMerge, XlsxStreamSheet, col_index_to_letters, parse_cell_ref,
    parse_xlsx_shared_strings_xml, parse_xlsx_sheet_xml,
};
pub use xml_entities::{
    InvalidXmlCharPolicy, MAX_XML_ENTITY_EXPANSIONS, MAX_XML_ENTITY_LEN, decode_entities_bounded,
    decode_xml_entities, decode_xml_entities_with_stats, is_valid_xml_char,
};
pub use xml_stream::{MAX_XML_DEPTH, XmlStreamError, XmlStreamTokenizer, XmlToken};

pub const ENGINE_VERSION: &str = env!("CARGO_PKG_VERSION");
