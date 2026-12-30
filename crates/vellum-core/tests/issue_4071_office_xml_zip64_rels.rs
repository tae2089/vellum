//! Regression tests for `#4071`: quote-/comment-aware XML tag scanning,
//! `p14` + `spreadsheetml` namespace normalization, ZIP64 + EOCD comment validation,
//! and `.rels`-based OOXML part resolution.

use vellum_core::xlsx::drawing_anchor::find_tag_blocks;
use vellum_core::xlsx::parse_xlsx_workbook;
use vellum_core::xlsx::types::XlsxParseOptions;
use vellum_core::xlsx::xml_normalize::normalize_office_xml;
use vellum_core::xlsx::zip::{ZipReadBudget, list_zip_entries, read_zip_entry_text};

#[allow(clippy::cast_possible_truncation)]
fn push_stored_zip(entries: &[(&str, &[u8])], comment: &[u8], zip64: bool) -> Vec<u8> {
    let mut out = Vec::new();
    let mut cd = Vec::new();
    for &(name, data) in entries {
        let local_off = out.len() as u64;
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        let sz = data.len() as u32;
        out.extend_from_slice(&sz.to_le_bytes());
        out.extend_from_slice(&sz.to_le_bytes());
        out.extend_from_slice(&(name.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(data);

        let mut extra = Vec::new();
        let (cd_comp, cd_uncomp, cd_off) = if zip64 {
            extra.extend_from_slice(&0x0001u16.to_le_bytes());
            extra.extend_from_slice(&24u16.to_le_bytes());
            extra.extend_from_slice(&(data.len() as u64).to_le_bytes());
            extra.extend_from_slice(&(data.len() as u64).to_le_bytes());
            extra.extend_from_slice(&local_off.to_le_bytes());
            (0xFFFF_FFFFu32, 0xFFFF_FFFFu32, 0xFFFF_FFFFu32)
        } else {
            (sz, sz, local_off as u32)
        };
        cd.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        cd.extend_from_slice(&45u16.to_le_bytes());
        cd.extend_from_slice(&45u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u32.to_le_bytes());
        cd.extend_from_slice(&0u32.to_le_bytes());
        cd.extend_from_slice(&cd_comp.to_le_bytes());
        cd.extend_from_slice(&cd_uncomp.to_le_bytes());
        cd.extend_from_slice(&(name.len() as u16).to_le_bytes());
        cd.extend_from_slice(&(extra.len() as u16).to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u32.to_le_bytes());
        cd.extend_from_slice(&cd_off.to_le_bytes());
        cd.extend_from_slice(name.as_bytes());
        cd.extend_from_slice(&extra);
    }
    let cd_off = out.len() as u64;
    let cd_size = cd.len() as u64;
    out.extend_from_slice(&cd);
    if zip64 {
        let z64_off = out.len() as u64;
        out.extend_from_slice(&0x0606_4b50u32.to_le_bytes());
        out.extend_from_slice(&44u64.to_le_bytes());
        out.extend_from_slice(&45u16.to_le_bytes());
        out.extend_from_slice(&45u16.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&(entries.len() as u64).to_le_bytes());
        out.extend_from_slice(&(entries.len() as u64).to_le_bytes());
        out.extend_from_slice(&cd_size.to_le_bytes());
        out.extend_from_slice(&cd_off.to_le_bytes());
        out.extend_from_slice(&0x0706_4b50u32.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&z64_off.to_le_bytes());
        out.extend_from_slice(&1u32.to_le_bytes());
    }
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    let (cnt, sz32, off32) = if zip64 {
        (0xFFFFu16, 0xFFFF_FFFFu32, 0xFFFF_FFFFu32)
    } else {
        (entries.len() as u16, cd_size as u32, cd_off as u32)
    };
    out.extend_from_slice(&cnt.to_le_bytes());
    out.extend_from_slice(&cnt.to_le_bytes());
    out.extend_from_slice(&sz32.to_le_bytes());
    out.extend_from_slice(&off32.to_le_bytes());
    out.extend_from_slice(&(comment.len() as u16).to_le_bytes());
    out.extend_from_slice(comment);
    out
}

#[test]
fn quote_and_comment_aware_xml_tag_scanning() {
    let xml = r#"<root><!-- <item a="fake"/> --><item label="a > b"><v>ok</v></item><![CDATA[<item/>]]></root>"#;
    let items = find_tag_blocks(xml, "item");
    assert_eq!(items.len(), 1);
    assert!(items[0].contains("a > b"));
}

#[test]
fn normalizes_p14_and_spreadsheetml_aliases() {
    let p14 = "http://schemas.microsoft.com/office/powerpoint/2010/main";
    let xml = format!(r#"<pm:media xmlns:pm="{p14}"/>"#);
    assert!(normalize_office_xml(xml).contains("<p14:media"));

    let ss = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    let wb = format!(r#"<s:workbook xmlns:s="{ss}"><s:sheets/></s:workbook>"#);
    let norm = normalize_office_xml(wb);
    assert!(norm.starts_with("<workbook "));
    assert!(norm.contains("<sheets/>"));
}

#[test]
#[allow(clippy::cast_possible_truncation)]
fn zip64_eocd_comment_guard_and_custom_rels_workbook() {
    // Embedded fake EOCD signature inside ZIP comment must be ignored.
    let mut fake_comment = b"PK\x05\x06".to_vec();
    fake_comment.extend_from_slice(&[0u8; 20]);
    let z = push_stored_zip(&[("a.txt", b"hello")], &fake_comment, true);
    let entries = list_zip_entries(&z).expect("zip64 entries");
    assert_eq!(entries.len(), 1);
    let mut budget = ZipReadBudget::new(1024);
    assert_eq!(
        read_zip_entry_text(&z, &entries[0], &mut budget).expect("read"),
        "hello"
    );

    // Workbook located at custom path resolved through _rels/.rels.
    let root_rels = br#"<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="/custom/wb.xml"/></Relationships>"#;
    let wb = br#"<workbook><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>"#;
    let wb_rels = br#"<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="sheets/s1.xml"/></Relationships>"#;
    let s1 = br#"<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>ok</t></is></c></row></sheetData></worksheet>"#;
    let xlsx = push_stored_zip(
        &[
            ("_rels/.rels", root_rels),
            ("custom/wb.xml", wb),
            ("custom/_rels/wb.xml.rels", wb_rels),
            ("custom/sheets/s1.xml", s1),
        ],
        b"",
        false,
    );
    let model =
        parse_xlsx_workbook(&xlsx, "custom.xlsx", &XlsxParseOptions::default()).expect("xlsx");
    assert_eq!(model.sheets.len(), 1);
    assert_eq!(model.sheets[0].name, "S1");
}
