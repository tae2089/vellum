use vellum_core::{
    DiffOpKind, DxfStreamEntity, apply_dicom_lut16_rgba, apply_dicom_lut16_rgba_ex,
    decode_tiff_page, decrypt_aes_cbc, diff_rgba_buffers, diff_text_lines_linear, encrypt_aes_cbc,
    encrypt_rc4, parse_dxf_stream,
};

#[test]
fn rc4_and_aes_128_256_roundtrip_korean_payload() {
    let payload = "Vellum PDF 암호화 테스트 데이터 — 1234567890!".as_bytes();
    let rc4_key = b"secret-rc4-key16";
    let ct_rc4 = encrypt_rc4(rc4_key, payload).expect("rc4 enc");
    assert_ne!(ct_rc4, payload);
    assert_eq!(encrypt_rc4(rc4_key, &ct_rc4).expect("rc4 dec"), payload);

    let iv = [0x42u8; 16];
    let key128 = [0x11u8; 16];
    let ct128 = encrypt_aes_cbc(&key128, &iv, payload).expect("aes128 enc");
    assert_eq!(
        decrypt_aes_cbc(&key128, &ct128).expect("aes128 dec"),
        payload
    );

    let key256 = [0x29u8; 32];
    let ct256 = encrypt_aes_cbc(&key256, &iv, payload).expect("aes256 enc");
    assert_eq!(
        decrypt_aes_cbc(&key256, &ct256).expect("aes256 dec"),
        payload
    );
}

#[test]
fn rgba_diff_and_linear_text_diff_match_expected() {
    let before = vec![10, 20, 30, 255, 100, 100, 100, 255];
    let after = vec![10, 20, 30, 255, 200, 100, 100, 255];
    let diff = diff_rgba_buffers(&before, &after, 2, 1, 16).expect("rgba diff");
    assert_eq!(diff.summary.changed_pixels, 1);
    assert_eq!(diff.summary.total_pixels, 2);
    assert_eq!(&diff.heatmap[4..8], &[239, 68, 68, 255]);

    let txt = diff_text_lines_linear("하나\n둘\n셋", "하나\n둘수정\n셋\n넷").expect("text diff");
    assert_eq!(txt.unchanged_count, 2);
    assert_eq!(txt.added_count, 2);
    assert_eq!(txt.removed_count, 1);
    assert!(
        txt.ops
            .iter()
            .any(|op| op.kind == DiffOpKind::Equal && op.value == "하나")
    );
}

fn build_single_page_tiff_le(pixels: &[u8]) -> Vec<u8> {
    // Minimal 2x1 RGB uncompressed TIFF (IFD at offset 8, 6 entries -> 80 bytes).
    let mut buf = Vec::new();
    buf.extend_from_slice(b"II");
    buf.extend_from_slice(&42u16.to_le_bytes());
    buf.extend_from_slice(&8u32.to_le_bytes());
    buf.extend_from_slice(&6u16.to_le_bytes());
    let pixel_off: u32 = 8 + 2 + 6 * 12 + 4;
    let entries: [(u16, u16, u32, u32); 6] = [
        (256, 4, 1, 2),                                         // ImageWidth
        (257, 4, 1, 1),                                         // ImageLength
        (259, 3, 1, 1),                                         // Compression = None
        (273, 4, 1, pixel_off),                                 // StripOffsets
        (277, 3, 1, 3),                                         // SamplesPerPixel = RGB
        (279, 4, 1, u32::try_from(pixels.len()).expect("len")), // StripByteCounts
    ];
    for (tag, typ, cnt, val) in entries {
        buf.extend_from_slice(&tag.to_le_bytes());
        buf.extend_from_slice(&typ.to_le_bytes());
        buf.extend_from_slice(&cnt.to_le_bytes());
        buf.extend_from_slice(&val.to_le_bytes());
    }
    buf.extend_from_slice(&0u32.to_le_bytes());
    buf.extend_from_slice(pixels);
    buf
}

#[test]
fn tiff_page_decode_dicom_lut16_and_dxf_stream_work() {
    let tiff = build_single_page_tiff_le(&[255, 0, 0, 0, 255, 128]);
    let page = decode_tiff_page(&tiff, 0).expect("tiff decode");
    assert_eq!(page.page_count, 1);
    assert_eq!(page.width, 2);
    assert_eq!(&page.rgba[0..4], &[255, 0, 0, 255]);
    assert_eq!(&page.rgba[4..8], &[0, 255, 128, 255]);

    let lut_rgba = apply_dicom_lut16_rgba(&[0, 500, 1000], 3, 1, 500.0, 1000.0, 1.0, 0.0, false)
        .expect("dicom lut");
    assert_eq!(lut_rgba[0], 0);
    assert_eq!(lut_rgba[4], 128);
    assert_eq!(lut_rgba[8], 255);

    let dxf = "0\nSECTION\n2\nENTITIES\n0\nLINE\n8\nWALL\n10\n0\n20\n0\n11\n100\n21\n50\n0\nCIRCLE\n8\nDOOR\n10\n10\n20\n20\n40\n5\n0\nENDSEC\n0\nEOF\n";
    let parsed = parse_dxf_stream(dxf).expect("dxf parse");
    assert_eq!(parsed.layers, vec!["DOOR", "WALL"]);
    assert_eq!(parsed.entities.len(), 2);
    assert!(matches!(parsed.entities[0], DxfStreamEntity::Line { .. }));
    assert!(matches!(parsed.entities[1], DxfStreamEntity::Circle { .. }));
}

#[test]
fn tiff_white_is_zero_planar_rgb_and_signed_12bit_dicom_lut() {
    let build_tiff = |entries: &[(u16, u16, u32, u32)], pixels: &[u8]| {
        let mut buf = Vec::new();
        buf.extend_from_slice(b"II");
        buf.extend_from_slice(&42u16.to_le_bytes());
        buf.extend_from_slice(&8u32.to_le_bytes());
        let data_off = 8 + 2 + entries.len() * 12 + 4;
        buf.extend_from_slice(&(u16::try_from(entries.len()).expect("len")).to_le_bytes());
        for &(tag, typ, cnt, val) in entries {
            buf.extend_from_slice(&tag.to_le_bytes());
            buf.extend_from_slice(&typ.to_le_bytes());
            buf.extend_from_slice(&cnt.to_le_bytes());
            let v = if tag == 273 {
                u32::try_from(data_off).expect("offset")
            } else {
                val
            };
            buf.extend_from_slice(&v.to_le_bytes());
        }
        buf.extend_from_slice(&0u32.to_le_bytes());
        buf.extend_from_slice(pixels);
        buf
    };
    let gray_inv = build_tiff(
        &[
            (256, 3, 1, 2),
            (257, 3, 1, 1),
            (258, 3, 1, 8),
            (259, 3, 1, 1),
            (262, 3, 1, 0),
            (273, 4, 1, 0),
            (277, 3, 1, 1),
            (278, 3, 1, 1),
            (279, 4, 1, 2),
        ],
        &[0, 255],
    );
    let inv_page = decode_tiff_page(&gray_inv, 0).expect("white is zero");
    assert_eq!(&inv_page.rgba[0..4], &[255, 255, 255, 255]);
    assert_eq!(&inv_page.rgba[4..8], &[0, 0, 0, 255]);

    let planar = build_tiff(
        &[
            (256, 3, 1, 2),
            (257, 3, 1, 1),
            (258, 3, 1, 8),
            (259, 3, 1, 1),
            (273, 4, 1, 0),
            (277, 3, 1, 3),
            (278, 3, 1, 1),
            (279, 4, 1, 6),
            (284, 3, 1, 2),
        ],
        &[10, 20, 30, 40, 50, 60],
    );
    let p_page = decode_tiff_page(&planar, 0).expect("planar rgb");
    assert_eq!(p_page.rgba, vec![10, 30, 50, 255, 20, 40, 60, 255]);

    // Signed 12-bit with upper unused bits set: 0xF800 -> -2048, 0xF000 -> 0, 0x07FF -> 2047
    let signed = apply_dicom_lut16_rgba_ex(
        &[0xF800, 0xF000, 0x07FF],
        3,
        1,
        0.0,
        4095.0,
        1.0,
        0.0,
        false,
        1,
        12,
    )
    .expect("signed 12bit");
    assert_eq!((signed[0], signed[4], signed[8]), (0, 128, 255));
}
