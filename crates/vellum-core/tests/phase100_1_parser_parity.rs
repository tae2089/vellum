//! Phase 100-1 (#1181 / #2178): Rust-side parity verification for DOCX, PPTX, DXF, and TIFF
//! streaming parsers against the TypeScript parser contract.

use vellum_core::dxf_stream::{DxfStreamEntity, parse_dxf_stream};
use vellum_core::ooxml_stream::{DocxStreamBlock, parse_docx_stream_xml};
use vellum_core::pptx_stream::parse_pptx_stream_xml;
use vellum_core::tiff_dicom::{MediaDecoderError, decode_tiff_page};

#[test]
fn docx_hides_vanish_and_web_hidden_runs_but_keeps_explicit_false() {
    let xml = r#"<w:document><w:body>
      <w:p>
        <w:r><w:t>VISIBLE </w:t></w:r>
        <w:r><w:rPr><w:vanish/></w:rPr><w:t>SECRET_VANISH</w:t></w:r>
        <w:r><w:rPr><w:webHidden/></w:rPr><w:t>SECRET_WEB</w:t></w:r>
        <w:r><w:rPr><w:vanish w:val="0"/></w:rPr><w:t>SHOWN_AGAIN</w:t></w:r>
      </w:p>
    </w:body></w:document>"#;

    let doc = parse_docx_stream_xml("hidden.docx", xml).expect("parse docx");
    assert_eq!(doc.blocks.len(), 1);
    match &doc.blocks[0] {
        DocxStreamBlock::Paragraph { runs, .. } => {
            let joined: String = runs.iter().map(|r| r.text.as_str()).collect();
            assert_eq!(joined, "VISIBLE SHOWN_AGAIN");
            assert!(!joined.contains("SECRET_VANISH"));
            assert!(!joined.contains("SECRET_WEB"));
        }
        other => panic!("expected paragraph, got {other:?}"),
    }
}

#[test]
fn docx_separates_multi_paragraph_table_cells_with_newline() {
    let xml = r"<w:document><w:body>
      <w:tbl><w:tr>
        <w:tc>
          <w:p><w:r><w:t>금액 100</w:t></w:r></w:p>
          <w:p><w:r><w:t>50원</w:t></w:r></w:p>
          <w:p/>
        </w:tc>
        <w:tc>
          <w:p><w:r><w:t>단일</w:t></w:r></w:p>
        </w:tc>
      </w:tr></w:tbl>
    </w:body></w:document>";

    let doc = parse_docx_stream_xml("table.docx", xml).expect("parse docx");
    assert_eq!(
        doc.blocks[0],
        DocxStreamBlock::Table {
            rows: vec![vec!["금액 100\n50원".to_string(), "단일".to_string()]]
        }
    );
}

#[test]
fn docx_preserves_tabs_breaks_headings_indents_spacing_and_run_styles() {
    let xml = r#"<w:document><w:body>
      <w:p>
        <w:pPr><w:pStyle w:val="Heading2"/><w:ind w:left="720"/><w:spacing w:before="120" w:after="240"/></w:pPr>
        <w:r><w:rPr><w:b/><w:i/><w:u/><w:strike/><w:sz w:val="28"/><w:color w:val="AA1122"/></w:rPr><w:t>A</w:t><w:tab/><w:t>B</w:t><w:br/><w:t>C</w:t><w:cr/><w:t>D</w:t></w:r>
      </w:p>
    </w:body></w:document>"#;

    let doc = parse_docx_stream_xml("fmt.docx", xml).expect("parse docx");
    match &doc.blocks[0] {
        DocxStreamBlock::Paragraph {
            runs,
            heading_level,
            indent_left,
            space_before,
            space_after,
            ..
        } => {
            assert_eq!(*heading_level, Some(2));
            assert_eq!(*indent_left, Some(36.0));
            assert_eq!(*space_before, Some(6.0));
            assert_eq!(*space_after, Some(12.0));
            assert_eq!(runs[0].text, "A\tB\nC\nD");
            assert!(runs[0].style.bold && runs[0].style.italic);
            assert!(runs[0].style.underline && runs[0].style.strike);
            assert_eq!(runs[0].style.font_size, Some(14.0));
            assert_eq!(runs[0].style.color.as_deref(), Some("#AA1122"));
        }
        other => panic!("expected paragraph, got {other:?}"),
    }
}

#[test]
fn pptx_hides_hidden_shape_and_documents_tab_gap_for_ts_gating() {
    let xml = r#"<p:sld><p:cSld><p:spTree>
      <p:sp><p:nvSpPr><p:cNvPr id="1" name="Hidden" hidden="1"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:txBody><a:p><a:r><a:t>SECRET</a:t></a:r></a:p></p:txBody></p:sp>
      <p:sp><p:nvSpPr><p:cNvPr id="2" name="Body"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:txBody><a:p><a:r><a:t>A</a:t></a:r><a:tab/><a:r><a:t>B</a:t></a:r></a:p></p:txBody></p:sp>
    </p:spTree></p:cSld></p:sld>"#;
    let slide = parse_pptx_stream_xml(0, xml).expect("parse pptx");
    assert_eq!(slide.text_boxes.len(), 1);
    // Rust PPTX parser ignores <a:tab/>, which is why TS gates a:tab via PPTX_UNSUPPORTED_FEATURE_RE.
    assert_eq!(slide.text_boxes[0].paragraphs[0], "AB");
}

#[test]
fn dxf_basic_entities_match_and_invisible_gap_justifies_ts_gating() {
    let dxf = "0\nSECTION\n2\nENTITIES\n0\nLINE\n8\nWALL\n10\n0\n20\n0\n11\n10\n21\n5\n0\nLINE\n60\n1\n10\n0\n20\n0\n11\n99\n21\n99\n0\nENDSEC\n0\nEOF\n";
    let doc = parse_dxf_stream(dxf).expect("parse dxf");
    // Rust DXF parser emits invisible (60=1) lines, which is why TS gates code 60!=0.
    assert_eq!(doc.entities.len(), 2);
    assert!(matches!(&doc.entities[0], DxfStreamEntity::Line { layer, .. } if layer == "WALL"));
}

fn build_rgb_tiff(width: u32, height: u32, pixels: &[u8], bps: u16) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(b"II");
    out.extend_from_slice(&42u16.to_le_bytes());
    let pixel_offset = 8u32;
    let ifd_offset = pixel_offset + u32::try_from(pixels.len()).expect("len");
    out.extend_from_slice(&ifd_offset.to_le_bytes());
    out.extend_from_slice(pixels);

    let bps_offset = ifd_offset + 2 + 8 * 12 + 4;
    let entries: [(u16, u16, u32, [u8; 4]); 8] = [
        (256, 4, 1, width.to_le_bytes()),
        (257, 4, 1, height.to_le_bytes()),
        (258, 3, 3, bps_offset.to_le_bytes()),
        (259, 3, 1, [1, 0, 0, 0]),
        (262, 3, 1, [2, 0, 0, 0]),
        (273, 4, 1, pixel_offset.to_le_bytes()),
        (277, 3, 1, [3, 0, 0, 0]),
        (
            279,
            4,
            1,
            u32::try_from(pixels.len()).expect("len").to_le_bytes(),
        ),
    ];
    out.extend_from_slice(&u16::try_from(entries.len()).expect("cnt").to_le_bytes());
    for (tag, ty, cnt, val) in entries {
        out.extend_from_slice(&tag.to_le_bytes());
        out.extend_from_slice(&ty.to_le_bytes());
        out.extend_from_slice(&cnt.to_le_bytes());
        out.extend_from_slice(&val);
    }
    out.extend_from_slice(&0u32.to_le_bytes());
    for _ in 0..3 {
        out.extend_from_slice(&bps.to_le_bytes());
    }
    out
}

#[test]
fn tiff_decodes_8bit_chunky_rgb_and_rejects_16bit_for_ts_gating() {
    let tiff8 = build_rgb_tiff(2, 1, &[255, 0, 0, 0, 128, 255], 8);
    let page = decode_tiff_page(&tiff8, 0).expect("decode 8-bit rgb");
    assert_eq!(page.width, 2);
    assert_eq!(page.height, 1);
    assert_eq!(page.rgba, vec![255, 0, 0, 255, 0, 128, 255, 255]);

    let tiff16 = build_rgb_tiff(1, 1, &[0, 255, 0, 0, 0, 0], 16);
    assert_eq!(
        decode_tiff_page(&tiff16, 0),
        Err(MediaDecoderError::UnsupportedBitsPerSample(16))
    );
}
