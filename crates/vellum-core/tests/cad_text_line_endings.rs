use vellum_core::model3d::{Model3dLimits, parse_obj_mesh};
use vellum_core::{DxfStreamEntity, parse_dxf_stream};

#[test]
fn cad_parsers_accept_lf_crlf_and_cr() {
    for eol in ["\n", "\r\n", "\r"] {
        let dxf = [
            "0", "SECTION", "2", "ENTITIES", "0", "LINE", "8", "PLAN", "10", "11", "20", "23",
            "11", "37", "21", "-5", "0", "ENDSEC", "0", "EOF",
        ]
        .join(eol);
        let doc = parse_dxf_stream(&dxf).expect("DXF document");
        assert_eq!(
            doc.entities,
            vec![DxfStreamEntity::Line {
                layer: "PLAN".into(),
                color_index: None,
                true_color: None,
                x1: 11.0,
                y1: 23.0,
                x2: 37.0,
                y2: -5.0,
            }],
            "DXF line ending {eol:?}",
        );

        let obj = ["v 0 0 0", "v 2 0 0", "v 0 3 0", "f 1 2 \\", "3"].join(eol);
        let mesh = parse_obj_mesh(obj.as_bytes(), Model3dLimits::default()).expect("OBJ mesh");
        let expected = [0.0, 0.0, 0.0, 2.0, 0.0, 0.0, 0.0, 3.0, 0.0];
        assert!(
            mesh.positions
                .iter()
                .map(|v| v.to_bits())
                .eq(expected.map(f32::to_bits)),
            "OBJ line ending {eol:?}: {:?}",
            mesh.positions,
        );
        assert_eq!(mesh.indices, [0, 1, 2], "OBJ line ending {eol:?}");
    }
}
