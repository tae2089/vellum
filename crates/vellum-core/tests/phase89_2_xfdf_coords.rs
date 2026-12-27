use vellum_core::PdfPageGeometry;
use vellum_core::annotation::AnnotationKind;
use vellum_core::xfdf::{
    export_xfdf_with_page_geometry, export_xfdf_with_page_sizes, import_xfdf_with_page_sizes,
};

#[test]
fn sub_1pt_stroke_widths_normalize_when_coords_are_pdf_points() {
    let page = (600.0_f32, 800.0_f32);
    for pt in [0.25_f32, 0.5_f32, 1.0_f32] {
        let xml = format!(
            r##"<xfdf xmlns="http://ns.adobe.com/xfdf/"><annots>
                <square page="0" name="sq" rect="200,300,300,400" color="#FF0000" width="{pt}"/>
                <line page="0" name="ln" start="100,200" end="300,400" width="{pt}"/>
                <polygon page="0" name="pg" width="{pt}"><vertices>100,100;200,200;150,300</vertices></polygon>
                <ink page="0" name="ik" rect="100,100,200,200" width="{pt}"><inklist><gesture>100,100;200,200</gesture></inklist></ink>
            </annots></xfdf>"##
        );
        let report = import_xfdf_with_page_sizes(&xml, &[page]).expect("import sub-1pt XFDF");
        assert_eq!(report.annotations.len(), 4);
        let expected = pt / page.0;
        for annot in &report.annotations {
            let (AnnotationKind::Rectangle {
                stroke_width: sw, ..
            }
            | AnnotationKind::Arrow {
                stroke_width: sw, ..
            }
            | AnnotationKind::Polygon {
                stroke_width: sw, ..
            }
            | AnnotationKind::Ink {
                stroke_width: sw, ..
            }) = annot.kind
            else {
                panic!("unexpected kind");
            };
            assert!(
                (sw - expected).abs() < 1e-5,
                "pt={pt}, expected={expected}, got={sw}"
            );
        }
        let exported = export_xfdf_with_page_sizes(&report.annotations, &[page]);
        assert!(
            exported.contains(&format!("width=\"{pt:.4}\"")),
            "exported missing width={pt:.4}:\n{exported}"
        );
    }
}

#[test]
fn legacy_normalized_stroke_widths_stay_unchanged() {
    let page = (600.0_f32, 800.0_f32);
    for ratio in [0.003_333_f32, 0.005_f32, 0.5_f32] {
        let xml = format!(
            r##"<xfdf xmlns="http://ns.adobe.com/xfdf/"><annots>
                <square page="0" name="leg" rect="0.1,0.2,0.3,0.4" color="#FF0000" width="{ratio}"/>
            </annots></xfdf>"##
        );
        let report = import_xfdf_with_page_sizes(&xml, &[page]).expect("import legacy XFDF");
        match report.annotations[0].kind {
            AnnotationKind::Rectangle { stroke_width, .. } => {
                assert!((stroke_width - ratio).abs() < 1e-6);
            }
            _ => panic!("expected rectangle"),
        }
    }
}

#[test]
fn rotated_and_cropped_geometry_roundtrips_cleanly() {
    let page = (600.0_f32, 800.0_f32);
    let xml = r##"<xfdf xmlns="http://ns.adobe.com/xfdf/"><annots>
        <square page="0" name="sq1" rect="120,240,300,480" color="#FF0000" width="0.5"/>
    </annots></xfdf>"##;
    let report = import_xfdf_with_page_sizes(xml, &[page]).expect("import");
    let annot = &report.annotations[0];
    for rot in [0_u16, 90, 180, 270] {
        let geom = PdfPageGeometry {
            crop_box: [50.0, 100.0, 450.0, 700.0],
            rotation: rot,
        };
        let exported = export_xfdf_with_page_geometry(std::slice::from_ref(annot), &[geom]);
        assert!(exported.contains("name=\"sq1\""));
        assert!(exported.contains("width=\"0.5000\"") || exported.contains("width=\"0.3333\""));
    }
}
