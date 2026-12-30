//! Regression tests for `#4073`: TIFF CMYK/Palette/Unsupported photometric,
//! DICOM `high_bit` + `LINEAR`/`LINEAR_EXACT` LUT, DXF `0/SECTION`, HATCH scale-relative
//! spacing & line edges, LWPOLYLINE code 42 bulge, and 3D scaled epsilons / NaN OBJ filtering.

use vellum_core::dxf_stream::{DxfStreamEntity, parse_dxf_stream};
use vellum_core::model3d::{Model3dLimits, parse_obj_mesh, triangulate_polygon_3d};
use vellum_core::tiff_dicom::{MediaDecoderError, apply_dicom_lut16_rgba_v2, decode_tiff_page};

#[allow(clippy::cast_possible_truncation)]
fn build_single_ifd_tiff(
    width: u32,
    height: u32,
    samples: u32,
    bps: u32,
    photometric: u32,
    pixel_data: &[u8],
    colormap: Option<&[u16]>,
) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(b"II");
    out.extend_from_slice(&42u16.to_le_bytes());
    out.extend_from_slice(&8u32.to_le_bytes());
    let num_tags: u16 = if colormap.is_some() { 10 } else { 9 };
    let after_ifd = 8usize + 2 + (num_tags as usize) * 12 + 4;
    let mut extra = Vec::new();
    let pix_off = (after_ifd + extra.len()) as u32;
    extra.extend_from_slice(pixel_data);
    let cmap_off = colormap.map(|cm| {
        let o = (after_ifd + extra.len()) as u32;
        for &v in cm {
            extra.extend_from_slice(&v.to_le_bytes());
        }
        o
    });
    let bps_val: u32 = bps;
    let bps_off = if samples == 1 {
        None
    } else {
        let o = (after_ifd + extra.len()) as u32;
        for _ in 0..samples {
            extra.extend_from_slice(&(bps as u16).to_le_bytes());
        }
        Some(o)
    };
    let push_tag = |buf: &mut Vec<u8>, tag: u16, ty: u16, cnt: u32, val: u32| {
        buf.extend_from_slice(&tag.to_le_bytes());
        buf.extend_from_slice(&ty.to_le_bytes());
        buf.extend_from_slice(&cnt.to_le_bytes());
        buf.extend_from_slice(&val.to_le_bytes());
    };
    out.extend_from_slice(&num_tags.to_le_bytes());
    push_tag(&mut out, 256, 4, 1, width);
    push_tag(&mut out, 257, 4, 1, height);
    if let Some(o) = bps_off {
        push_tag(&mut out, 258, 3, samples, o);
    } else {
        push_tag(&mut out, 258, 3, 1, bps_val);
    }
    push_tag(&mut out, 259, 3, 1, 1);
    push_tag(&mut out, 262, 3, 1, photometric);
    push_tag(&mut out, 273, 4, 1, pix_off);
    push_tag(&mut out, 277, 3, 1, samples);
    push_tag(&mut out, 278, 4, 1, height);
    push_tag(&mut out, 279, 4, 1, pixel_data.len() as u32);
    if let Some(o) = cmap_off {
        push_tag(&mut out, 320, 3, 768, o);
    }
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&extra);
    out
}

#[test]
fn tiff_handles_cmyk_palette_and_rejects_ycbcr() {
    // Pure cyan (255, 0, 0, 0) -> RGB (0, 255, 255, 255).
    let cmyk = build_single_ifd_tiff(1, 1, 4, 8, 5, &[255, 0, 0, 0], None);
    let page = decode_tiff_page(&cmyk, 0).expect("cmyk");
    assert_eq!(page.rgba, vec![0, 255, 255, 255]);

    let mut cmap = vec![0u16; 768];
    cmap[1] = 0xAA00;
    cmap[256 + 1] = 0x5500;
    cmap[512 + 1] = 0xFF00;
    let pal = build_single_ifd_tiff(1, 1, 1, 8, 3, &[1], Some(&cmap));
    let pal_page = decode_tiff_page(&pal, 0).expect("palette");
    assert_eq!(pal_page.rgba, vec![0xAA, 0x55, 0xFF, 255]);

    let ycbcr = build_single_ifd_tiff(1, 1, 3, 8, 6, &[0, 0, 0], None);
    assert_eq!(
        decode_tiff_page(&ycbcr, 0),
        Err(MediaDecoderError::UnsupportedPhotometric(6))
    );
}

#[test]
fn dicom_lut_v2_aligns_high_bit_and_linear_exact() {
    // 12-bit stored in high bits [15..=4] (high_bit=15, bits_stored=12): value 2048 << 4 = 32768.
    let shifted = [2048u16 << 4];
    let exact = apply_dicom_lut16_rgba_v2(
        &shifted, 1, 1, 2048.0, 4096.0, 1.0, 0.0, false, 0, 12, 15, true,
    )
    .expect("exact");
    assert_eq!(exact[0], 128);
    let linear = apply_dicom_lut16_rgba_v2(
        &[100u16],
        1,
        1,
        100.0,
        1.0,
        1.0,
        0.0,
        false,
        0,
        12,
        11,
        false,
    )
    .expect("linear");
    assert_eq!(linear[0], 255);
}

#[test]
fn dxf_requires_section_header_handles_small_hatch_and_bulge() {
    let dxf = "0\nSECTION\n2\nENTITIES\n\
0\nLWPOLYLINE\n8\n0\n70\n0\n10\n0\n20\n0\n42\n1\n10\n10\n20\n0\n\
0\nHATCH\n8\n0\n2\nANSI31\n70\n0\n92\n1\n93\n4\n\
72\n1\n10\n0\n20\n0\n11\n1\n21\n0\n\
72\n1\n10\n1\n20\n0\n11\n1\n21\n1\n\
72\n1\n10\n1\n20\n1\n11\n0\n21\n1\n\
72\n1\n10\n0\n20\n1\n11\n0\n21\n0\n\
41\n0.1\n52\n0\n0\nENDSEC\n0\nEOF\n";
    let doc = parse_dxf_stream(dxf).expect("dxf");
    let has_arc_pts = doc.entities.iter().any(|e| match e {
        DxfStreamEntity::LwPolyline { points, .. } => points.len() > 2,
        _ => false,
    });
    assert!(has_arc_pts, "bulge=1 should tessellate into arc points");
    let hatch_lines = doc
        .entities
        .iter()
        .filter(|e| matches!(e, DxfStreamEntity::Line { .. }))
        .count();
    assert!(
        hatch_lines > 0,
        "small 1x1 hatch should still emit fill lines"
    );
}

#[test]
fn obj_skips_nan_vertices_and_incomplete_faces_and_triangulates_tiny_polys() {
    let obj = b"v 0 0 0\nv NaN 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\nf 1 3 4\n";
    let mesh = parse_obj_mesh(obj, Model3dLimits::default()).expect("obj");
    assert_eq!(mesh.positions.len() / 3, 3);
    assert_eq!(mesh.indices.len() / 3, 1);

    let tiny = [
        [0.0, 0.0, 0.0],
        [1e-6, 0.0, 0.0],
        [1e-6, 1e-6, 0.0],
        [0.0, 1e-6, 0.0],
    ];
    assert_eq!(triangulate_polygon_3d(&tiny).len(), 2);
}
