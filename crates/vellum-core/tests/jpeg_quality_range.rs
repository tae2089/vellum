//! Every quality the encoder accepts gives a JPEG (#4008).

use vellum_core::jpeg_encode::{JpegDetail, encode_jpeg};

#[test]
fn encodes_at_every_quality_with_clean_black_edges() {
    let bgr = [40u8, 90, 200].repeat(16 * 16);
    for quality in 1..=100 {
        let jpeg = encode_jpeg(
            &bgr,
            16,
            16,
            48,
            3,
            false,
            quality,
            JpegDetail::CleanBlackEdges,
        )
        .expect("jpeg");
        assert!(jpeg.starts_with(&[0xff, 0xd8]) && jpeg.ends_with(&[0xff, 0xd9]));
    }
}
