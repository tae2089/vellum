use vellum_core::tiff_dicom::{MAX_DECODE_BYTES, MAX_DECODE_PIXELS};
use vellum_core::{MediaDecoderError, decode_tiff_page};

fn build_tiff(entries: &[(u16, u16, u32, u32)], payload: &[u8]) -> Vec<u8> {
    let mut buf = Vec::new();
    buf.extend_from_slice(b"II");
    buf.extend_from_slice(&42u16.to_le_bytes());
    buf.extend_from_slice(&8u32.to_le_bytes());
    buf.extend_from_slice(&u16::try_from(entries.len()).expect("len").to_le_bytes());
    for &(tag, typ, cnt, val) in entries {
        buf.extend_from_slice(&tag.to_le_bytes());
        buf.extend_from_slice(&typ.to_le_bytes());
        buf.extend_from_slice(&cnt.to_le_bytes());
        buf.extend_from_slice(&val.to_le_bytes());
    }
    buf.extend_from_slice(&0u32.to_le_bytes());
    buf.extend_from_slice(payload);
    buf
}

#[test]
fn rejects_unsupported_samples_per_pixel_and_bits_per_sample() {
    let px = [10u8, 20, 30, 40];
    let pix_off = 8u32 + 2 + 6 * 12 + 4;
    for bad_spp in [0u32, 2, 5, 100] {
        let tiff = build_tiff(
            &[
                (256, 4, 1, 1),
                (257, 4, 1, 1),
                (259, 3, 1, 1),
                (273, 4, 1, pix_off),
                (277, 3, 1, bad_spp),
                (279, 4, 1, 4),
            ],
            &px,
        );
        assert_eq!(
            decode_tiff_page(&tiff, 0),
            Err(MediaDecoderError::UnsupportedSamplesPerPixel(bad_spp))
        );
    }

    let bad_bps = build_tiff(
        &[
            (256, 4, 1, 1),
            (257, 4, 1, 1),
            (258, 3, 1, 16),
            (259, 3, 1, 1),
            (273, 4, 1, 8 + 2 + 7 * 12 + 4),
            (277, 3, 1, 1),
            (279, 4, 1, 2),
        ],
        &[0, 0],
    );
    assert_eq!(
        decode_tiff_page(&bad_bps, 0),
        Err(MediaDecoderError::UnsupportedBitsPerSample(16))
    );
}

#[test]
fn rejects_pixel_overflow_tile_tags_and_bad_tag_counts() {
    let over_pixels = build_tiff(
        &[
            (256, 4, 1, 6000),
            (257, 4, 1, 6000), // 36M > 32M
            (259, 3, 1, 1),
            (273, 4, 1, 8),
            (277, 3, 1, 1),
            (279, 4, 1, 1),
        ],
        &[],
    );
    assert_eq!(
        decode_tiff_page(&over_pixels, 0),
        Err(MediaDecoderError::PixelLimitExceeded(MAX_DECODE_PIXELS))
    );

    let tiled = build_tiff(
        &[
            (256, 4, 1, 16),
            (257, 4, 1, 16),
            (277, 3, 1, 1),
            (322, 4, 1, 16),
            (323, 4, 1, 16),
        ],
        &[],
    );
    assert_eq!(
        decode_tiff_page(&tiled, 0),
        Err(MediaDecoderError::InvalidTileLayout)
    );

    let overflow_count = build_tiff(
        &[
            (256, 4, 1, 1),
            (257, 4, 1, 1),
            (273, 4, u32::MAX, 8),
            (277, 3, 1, 1),
            (279, 4, 1, 1),
        ],
        &[],
    );
    assert_eq!(
        decode_tiff_page(&overflow_count, 0),
        Err(MediaDecoderError::InvalidTagCount(273))
    );

    // Confirm byte budget constant equals 128 MiB
    assert_eq!(MAX_DECODE_BYTES, 128 * 1024 * 1024);

    // Strip offsets count > max_strips (height=2, explicit RowsPerStrip=2 => max 1)
    let mut payload = vec![0u8; 8];
    payload[0..4].copy_from_slice(&0u32.to_le_bytes());
    payload[4..8].copy_from_slice(&0u32.to_le_bytes());
    let off_table = 8u32 + 2 + 6 * 12 + 4;
    let bad_strips = build_tiff(
        &[
            (256, 4, 1, 1),
            (257, 4, 1, 2),
            (273, 4, 2, off_table),
            (277, 3, 1, 1),
            (278, 4, 1, 2),
            (279, 4, 1, 1),
        ],
        &payload,
    );
    assert_eq!(
        decode_tiff_page(&bad_strips, 0),
        Err(MediaDecoderError::InvalidTagCount(273))
    );
}
