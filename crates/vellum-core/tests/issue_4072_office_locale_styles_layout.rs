//! Regression tests for `#4072`: XLSX `<cellStyleXfs>` inheritance, locale-wired
//! built-in numFmt, sheet-width anchor end coordinates, and CJK-weighted office pagination.

use std::collections::HashMap;
use std::fmt::Write as _;

use vellum_core::office::parse_docx_xml;
use vellum_core::xlsx::drawing_anchor::parse_anchor_geom_with_sheet;
use vellum_core::xlsx::numfmt::format_xlsx_number_val_locale;
use vellum_core::xlsx::styles::parse_xlsx_styles;
use vellum_core::xlsx::types::XlsxSheetModel;

#[test]
fn inherits_cell_style_xfs_when_apply_flags_are_false_or_omitted() {
    let xml = r#"<styleSheet>
      <fonts><font><sz val="11"/></font><font><b/><sz val="14"/></font></fonts>
      <fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill></fills>
      <borders><border/></borders>
      <cellStyleXfs count="1"><xf numFmtId="2" fontId="1" fillId="1" borderId="0"/></cellStyleXfs>
      <cellXfs count="2">
        <xf xfId="0" fontId="0" fillId="0" borderId="0"/>
        <xf xfId="0" fontId="0" fillId="0" borderId="0" applyFont="1" applyFill="1" applyNumberFormat="1"/>
      </cellXfs>
    </styleSheet>"#;
    let parsed = parse_xlsx_styles(Some(xml), None);
    assert!(parsed.xfs[0].bold);
    assert_eq!(parsed.xfs[0].num_fmt_id, Some(2));
    assert_eq!(parsed.xfs[0].fill.as_deref(), Some("#ffff00"));
    assert!(!parsed.xfs[1].bold);
    assert_eq!(parsed.xfs[1].num_fmt_id, None);
    assert_eq!(parsed.xfs[1].fill, None);
}

#[test]
fn formats_east_asian_builtin_numfmt_for_explicit_locale() {
    let empty: HashMap<u32, String> = HashMap::new();
    let ja = format_xlsx_number_val_locale(45292.0, Some(31), &empty, false, &[], Some("ja-JP"));
    let ko = format_xlsx_number_val_locale(45292.0, Some(31), &empty, false, &[], Some("ko-KR"));
    assert!(ja.text.contains('年'), "got {}", ja.text);
    assert!(ko.text.contains('년'), "got {}", ko.text);
    let mut custom = HashMap::new();
    custom.insert(164, "aaaa".to_string());
    let ja_day =
        format_xlsx_number_val_locale(45292.0, Some(164), &custom, false, &[], Some("ja-JP"));
    let ko_day =
        format_xlsx_number_val_locale(45292.0, Some(164), &custom, false, &[], Some("ko-KR"));
    assert_eq!(ja_day.text, "月曜日");
    assert_eq!(ko_day.text, "월요일");
}

#[test]
fn uses_actual_sheet_col_widths_for_one_cell_anchor() {
    let mut sheet = XlsxSheetModel::default();
    sheet.col_widths.insert("0".into(), 200);
    sheet.col_widths.insert("1".into(), 200);
    let xml = r#"<xdr:oneCellAnchor>
      <xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
      <xdr:ext cx="1905000" cy="476250"/>
    </xdr:oneCellAnchor>"#;
    // 1905000 / 9525 = 200px, fits inside wide col 0 (200px) instead of spilling to col 1 (104px default).
    let geom = parse_anchor_geom_with_sheet(xml, false, Some(&sheet));
    assert_eq!(geom.to_col, 0);
}

#[test]
fn office_pagination_uses_page_height_and_cjk_widths() {
    let line = "가나다라마바사아자차카타파하".repeat(3); // 42 CJK chars = 84 visual cols (> 72)
    let mut body = String::new();
    for _ in 0..8 {
        let _ = write!(body, "<w:p><w:r><w:t>{line}</w:t></w:r></w:p>");
    }
    let short_page = format!(
        r#"<w:document><w:body>{body}<w:sectPr><w:pgSz w:w="11906" w:h="5000"/><w:pgMar w:top="720" w:bottom="720"/></w:sectPr></w:body></w:document>"#
    );
    let ir = parse_docx_xml("short", &short_page);
    assert!(
        ir.pages.len() >= 2,
        "expected multiple pages on short page height"
    );
}
