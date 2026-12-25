use super::XrefVerifyStatus;
use crate::signature_multi::verify_signature_only_increment_against;

fn base_pdf() -> Vec<u8> {
    b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>\nendobj\n4 0 obj\n<< /Length 2 >>\nstream\nhi\nendstream\nendobj\nxref\n0 5\ntrailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n".to_vec()
}

#[allow(clippy::cast_possible_truncation)]
fn zlib_stored(payload: &[u8]) -> Vec<u8> {
    let mut out = vec![0x78u8, 0x01u8, 0x01u8];
    let len = payload.len() as u16;
    out.extend_from_slice(&len.to_le_bytes());
    out.extend_from_slice(&(!len).to_le_bytes());
    out.extend_from_slice(payload);
    let (mut s1, mut s2) = (1u32, 0u32);
    for &b in payload {
        s1 = (s1 + u32::from(b)) % 65521;
        s2 = (s2 + s1) % 65521;
    }
    out.extend_from_slice(&((s2 << 16) | s1).to_be_bytes());
    out
}

#[test]
#[allow(clippy::cast_possible_truncation)]
fn accepts_flate_xref_stream_with_png_predictor() {
    let prev = base_pdf();
    let sig_obj = b"5 0 obj\n<< /Type /Sig /ByteRange [0 1 2 3] /Contents <00> >>\nendobj\n";
    let off = prev.len();
    let xref_off = off + sig_obj.len();
    let row = [0u8, 1u8, (off >> 8) as u8, (off & 0xff) as u8, 0u8];
    let compressed = zlib_stored(&row);
    let mut gap = sig_obj.to_vec();
    gap.extend_from_slice(
        format!(
            "6 0 obj\n<< /Type /XRef /Size 7 /Index [5 1] /W [1 2 1] /Root 1 0 R /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 4 >> /Length {} >>\nstream\n",
            compressed.len()
        )
        .as_bytes(),
    );
    gap.extend_from_slice(&compressed);
    gap.extend_from_slice(
        format!("\nendstream\nendobj\nstartxref\n{xref_off}\n%%EOF\n").as_bytes(),
    );
    assert_eq!(
        verify_signature_only_increment_against(&prev, &gap),
        XrefVerifyStatus::Valid
    );
}

#[test]
fn rejects_tampered_flate_xref_stream_offset() {
    let prev = base_pdf();
    let sig_obj = b"5 0 obj\n<< /Type /Sig /ByteRange [0 1 2 3] /Contents <00> >>\nendobj\n";
    let xref_off = prev.len() + sig_obj.len();
    let row = [1u8, 0u8, 10u8, 0u8];
    let compressed = zlib_stored(&row);
    let mut gap = sig_obj.to_vec();
    gap.extend_from_slice(
        format!(
            "6 0 obj\n<< /Type /XRef /Size 7 /Index [5 1] /W [1 2 1] /Root 1 0 R /Filter /FlateDecode /Length {} >>\nstream\n",
            compressed.len()
        )
        .as_bytes(),
    );
    gap.extend_from_slice(&compressed);
    gap.extend_from_slice(
        format!("\nendstream\nendobj\nstartxref\n{xref_off}\n%%EOF\n").as_bytes(),
    );
    assert_eq!(
        verify_signature_only_increment_against(&prev, &gap),
        XrefVerifyStatus::Tampered
    );
}

#[test]
fn marks_unsupported_filter_xref_stream_unverifiable() {
    let prev = base_pdf();
    let sig_obj = b"5 0 obj\n<< /Type /Sig /ByteRange [0 1 2 3] /Contents <00> >>\nendobj\n";
    let xref_off = prev.len() + sig_obj.len();
    let mut gap = sig_obj.to_vec();
    gap.extend_from_slice(b"6 0 obj\n<< /Type /XRef /Size 7 /W [1 2 1] /Root 1 0 R /Filter /ASCIIHexDecode /Length 4 >>\nstream\n0000\nendstream\nendobj\n");
    gap.extend_from_slice(format!("startxref\n{xref_off}\n%%EOF\n").as_bytes());
    assert_eq!(
        verify_signature_only_increment_against(&prev, &gap),
        XrefVerifyStatus::Unverifiable
    );
}
