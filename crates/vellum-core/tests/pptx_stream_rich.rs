use vellum_core::pptx_stream::parse_pptx_stream_xml;

#[test]
fn parses_pptx_slide_coords_tables_and_images() {
    let xml = r#"<p:sld><p:cSld><p:spTree>
      <p:sp><p:spPr><a:xfrm><a:off x="127000" y="254000"/><a:ext cx="1270000" cy="635000"/></a:xfrm></p:spPr>
        <p:txBody><a:p><a:r><a:t>슬라이드 제목</a:t></a:r></a:p></p:txBody></p:sp>
      <p:pic><p:blipFill><a:blip r:embed="rId2"/><a:srcRect l="10000" t="20000" r="0" b="5000"/></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="254000" cy="127000"/></a:xfrm></p:spPr></p:pic>
      <p:graphicFrame><p:xfrm><a:off x="12700" y="12700"/><a:ext cx="254000" cy="127000"/></p:xfrm>
        <a:graphic><a:graphicData><a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>표 값</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic>
      </p:graphicFrame>
    </p:spTree></p:cSld></p:sld>"#;
    let slide = parse_pptx_stream_xml(0, xml).expect("slide");
    assert_eq!(slide.text_boxes.len(), 1);
    assert!((slide.text_boxes[0].x - 10.0).abs() < 0.01);
    assert!((slide.text_boxes[0].width - 100.0).abs() < 0.01);
    assert_eq!(slide.text_boxes[0].paragraphs, vec!["슬라이드 제목"]);
    assert_eq!(slide.images.len(), 1);
    assert_eq!(slide.images[0].embed_id, "rId2");
    let crop = slide.images[0].src_rect.as_ref().expect("src_rect");
    assert!((crop.l - 0.1).abs() < 0.001);
    assert!((crop.t - 0.2).abs() < 0.001);
    assert!((crop.b - 0.05).abs() < 0.001);
    assert_eq!(slide.tables.len(), 1);
    assert_eq!(slide.tables[0].rows, vec![vec!["표 값".to_string()]]);
}

#[test]
fn parses_pptx_groups_and_connectors() {
    let xml = r#"<p:sld><p:cSld><p:spTree>
      <p:grpSp>
        <p:grpSpPr><a:xfrm><a:off x="127000" y="127000"/><a:ext cx="2540000" cy="1270000"/><a:chOff x="0" y="0"/><a:chExt cx="1270000" cy="635000"/></a:xfrm></p:grpSpPr>
        <p:sp><p:spPr><a:xfrm><a:off x="127000" y="63500"/><a:ext cx="254000" cy="127000"/></a:xfrm></p:spPr>
          <p:txBody><a:p><a:r><a:t>Grouped</a:t></a:r></a:p></p:txBody></p:sp>
      </p:grpSp>
      <p:cxnSp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="0"/></a:xfrm><a:ln w="25400"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:ln></p:spPr></p:cxnSp>
    </p:spTree></p:cSld></p:sld>"#;
    let slide = parse_pptx_stream_xml(1, xml).expect("slide");
    assert_eq!(slide.text_boxes.len(), 1);
    assert!((slide.text_boxes[0].x - 30.0).abs() < 0.01);
    assert!((slide.text_boxes[0].y - 20.0).abs() < 0.01);
    assert!((slide.text_boxes[0].width - 40.0).abs() < 0.01);
    assert_eq!(slide.connectors.len(), 1);
    assert_eq!(slide.connectors[0].stroke_color, "#FF0000");
    assert!((slide.connectors[0].stroke_width - 2.0).abs() < 0.01);
    let json = serde_json::to_string(&slide).expect("json");
    assert!(json.contains("\"srcRect\"") || !json.contains("src_rect"));
    assert!(json.contains("\"strokeColor\":\"#FF0000\""));
}
