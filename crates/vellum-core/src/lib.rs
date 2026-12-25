pub mod annotation;
mod cms_parse;
pub mod cms_verify;
pub mod compliance;
pub mod content_stream;
pub mod document;
pub mod history;
pub mod image_url;
mod mini_regex;
mod mini_regex_parse;
pub mod office;
pub mod pdf_gc;
pub mod search;
mod search_collapse;
pub mod search_index;
pub mod sha256;
mod signature_multi;
mod signature_scan;
pub mod signature_verify;
pub mod x509;
mod x509_chain;
mod x509_verify;
pub mod xfdf;
mod xfdf_coords;
mod xfdf_import;
mod xfdf_parse;
pub(crate) mod zlib_inflate;

pub use annotation::{Annotation, AnnotationKind, AnnotationStore, Color, Point, Rect};
pub use cms_verify::{CmsVerifyOutcome, verify_cms_signature};
pub use compliance::{
    ComplianceIssue, ComplianceProfile, ComplianceSeverity, PdfComplianceReport,
    validate_pdf_compliance,
};
pub use content_stream::redact_content_stream_text;
pub use document::{DocumentInfo, OutlineItem, PageInfo, Rotation};
pub use history::AnnotationCommand;
pub use image_url::is_safe_annotation_image_data_url;
pub use office::{
    OfficeBlock, OfficeDocumentIr, OfficeFormat, OfficePage, parse_docx_xml, parse_hwpx_xml,
};
pub use pdf_gc::{DuplicateStreamMapping, PdfGcReport, analyze_pdf_gc};
pub use search::{SearchQuery, TextMatchRange, search_pages};
pub use search_index::{IndexedSearchQuery, SearchIndex};
pub use signature_verify::{
    PdfSignatureInfo, PdfSignatureReport, verify_pdf_signatures, verify_pdf_signatures_with_options,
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

pub const ENGINE_VERSION: &str = env!("CARGO_PKG_VERSION");
