use std::fmt::Write as _;

use vellum_core::pdf_redact_post::{PostRedactRequest, scrub_and_verify_redacted_pdf};
use vellum_core::zlib_deflate::zlib_deflate;

fn build_classic_pdf(objs: &[String]) -> Vec<u8> {
    let mut pdf = String::from("%PDF-1.4\n");
    let mut offs = Vec::with_capacity(objs.len());
    for (i, body) in objs.iter().enumerate() {
        offs.push(pdf.len());
        let _ = write!(pdf, "{} 0 obj\n{body}\nendobj\n", i + 1);
    }
    let xref = pdf.len();
    let _ = write!(pdf, "xref\n0 {}\n0000000000 65535 f \n", objs.len() + 1);
    for off in offs {
        let _ = writeln!(pdf, "{off:010} 00000 n ");
    }
    let _ = write!(
        pdf,
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        objs.len() + 1
    );
    pdf.into_bytes()
}

fn build_classic_pdf_bytes(objs: &[Vec<u8>]) -> Vec<u8> {
    let mut pdf = b"%PDF-1.7\n".to_vec();
    let mut offs = Vec::with_capacity(objs.len());
    for (i, body) in objs.iter().enumerate() {
        offs.push(pdf.len());
        pdf.extend_from_slice(format!("{} 0 obj\n", i + 1).as_bytes());
        pdf.extend_from_slice(body);
        pdf.extend_from_slice(b"\nendobj\n");
    }
    let xref = pdf.len();
    pdf.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", objs.len() + 1).as_bytes());
    for off in offs {
        pdf.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            objs.len() + 1
        )
        .as_bytes(),
    );
    pdf
}

fn stream_obj(dict_extra: &str, data: &str) -> String {
    format!(
        "<< /Length {} {dict_extra} >>\nstream\n{data}\nendstream",
        data.len()
    )
}

fn req_scrub(tokens: &[&str]) -> PostRedactRequest {
    PostRedactRequest {
        scrub_side_copies: true,
        redacted_tokens: tokens.iter().map(|s| (*s).to_string()).collect(),
        scan_remaining_locations: !tokens.is_empty(),
        ..Default::default()
    }
}

#[test]
fn prunes_unused_tiling_pattern_and_nested_pattern() {
    let inner_pat = stream_obj(
        "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 100 40] /XStep 100 /YStep 40",
        "BT /F0 20 Tf 10 12 Td (SECRETPAT) Tj ET",
    );
    let outer_pat = stream_obj(
        "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 100 40] /XStep 100 /YStep 40 /Resources << /Pattern << /P2 6 0 R >> >>",
        "/Pattern cs /P2 scn 0 0 100 40 re f",
    );
    let pdf = build_classic_pdf(&[
        "<< /Type /Catalog /Pages 2 0 R >>".into(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Pattern << /P1 5 0 R >> /XObject << /ImgUnused 7 0 R >> /Shading << /ShUnused 8 0 R >> >> >>".into(),
        stream_obj("", "q 0 0 0 rg 10 10 80 30 re f Q"),
        outer_pat,
        inner_pat,
        stream_obj("/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8", "x"),
        "<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 10 10] >>".into(),
    ]);
    let out = scrub_and_verify_redacted_pdf(&pdf, &req_scrub(&["SECRETPAT"]));
    assert!(out.report.ok);
    assert!(out.report.changed);
    assert_eq!(out.report.remaining_locations, []);
    let text = String::from_utf8_lossy(&out.pdf_bytes);
    assert!(!text.contains("SECRETPAT"));
    assert!(!text.contains("/P1"));
    assert!(!text.contains("/P2"));
    assert!(!text.contains("/ImgUnused"));
    assert!(!text.contains("/ShUnused"));
}

#[test]
fn keeps_and_reports_pattern_still_used_on_page_other_page_or_form() {
    let pat = stream_obj(
        "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 120 40] /XStep 120 /YStep 40 /Resources << /Font << /F0 7 0 R >> >>",
        "BT /F0 20 Tf 10 12 Td [(SEC)(RETPAT)] TJ ET",
    );
    let form = stream_obj(
        "/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Resources << /Pattern << /PF 6 0 R >> >>",
        "/Pattern cs /PF scn 0 0 80 40 re f",
    );
    let pdf = build_classic_pdf(&[
        "<< /Type /Catalog /Pages 2 0 R >>".into(),
        "<< /Type /Pages /Kids [3 0 R 8 0 R] /Count 2 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Pattern << /P1 6 0 R >> /XObject << /Fm1 5 0 R >> >> >>".into(),
        stream_obj("", "/Fm1 Do"),
        form,
        pat,
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 9 0 R /Resources << /Pattern << /P2 6 0 R >> >> >>".into(),
        stream_obj("", "/Pattern cs /P2 scn 0 0 80 40 re f"),
    ]);
    let out = scrub_and_verify_redacted_pdf(&pdf, &req_scrub(&["SECRETPAT"]));
    assert!(out.report.ok);
    assert_eq!(out.report.remaining_locations.len(), 2);
    assert_eq!(out.report.remaining_locations[0].kind, "pattern");
    assert_eq!(out.report.remaining_locations[0].page_index, Some(0));
    assert_eq!(out.report.remaining_locations[1].kind, "pattern");
    assert_eq!(out.report.remaining_locations[1].page_index, Some(1));
    assert!(out.report.warnings.iter().all(|w| !w.contains("SECRETPAT")));
}

#[test]
fn handles_pattern_stored_in_objstm() {
    // Store the Catalog + Page (referencing pattern 5 0 R) inside an ObjStm.
    let o1 = b"<< /Type /Catalog /Pages 2 0 R >> ";
    let o2 = b"<< /Type /Pages /Kids [3 0 R] /Count 1 >> ";
    let o3 = b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Pattern << /P1 5 0 R >> >> >> ";
    let mut stm = Vec::new();
    let header = format!("1 0 2 {} 3 {} ", o1.len(), o1.len() + o2.len());
    stm.extend_from_slice(header.as_bytes());
    stm.extend_from_slice(o1);
    stm.extend_from_slice(o2);
    stm.extend_from_slice(o3);
    let first = header.len();
    let compressed = zlib_deflate(&stm);

    let mut objstm = format!(
        "<< /Type /ObjStm /N 3 /First {first} /Filter /FlateDecode /Length {} >>\nstream\n",
        compressed.len()
    )
    .into_bytes();
    objstm.extend_from_slice(&compressed);
    objstm.extend_from_slice(b"\nendstream");

    let pat_body = b"<< /Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 120 40] /XStep 120 /YStep 40 /Length 40 >>\nstream\nBT /F0 20 Tf 10 12 Td (SECRETPAT) Tj ET\nendstream";
    let mut pdf = b"%PDF-1.7\n".to_vec();
    let mut offs = [0usize; 7];
    // Write objects 4 (contents), 5 (pattern), 6 (objstm) with proper numbers.
    offs[4] = pdf.len();
    let c4 = b"0 0 0 rg 10 10 80 30 re f";
    pdf.extend_from_slice(format!("4 0 obj\n<< /Length {} >>\nstream\n", c4.len()).as_bytes());
    pdf.extend_from_slice(c4);
    pdf.extend_from_slice(b"\nendstream\nendobj\n");
    offs[5] = pdf.len();
    pdf.extend_from_slice(b"5 0 obj\n");
    pdf.extend_from_slice(pat_body);
    pdf.extend_from_slice(b"\nendobj\n");
    offs[6] = pdf.len();
    pdf.extend_from_slice(b"6 0 obj\n");
    pdf.extend_from_slice(&objstm);
    pdf.extend_from_slice(b"\nendobj\n");
    let xref_off = pdf.len();
    pdf.extend_from_slice(b"xref\n0 7\n0000000000 65535 f \n");
    for off in &offs[1..=6] {
        if *off == 0 {
            pdf.extend_from_slice(b"0000000000 65535 f \n");
        } else {
            pdf.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
        }
    }
    pdf.extend_from_slice(
        format!("trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n{xref_off}\n%%EOF\n").as_bytes(),
    );
    let _ = build_classic_pdf_bytes;
    let out = scrub_and_verify_redacted_pdf(&pdf, &req_scrub(&["SECRETPAT"]));
    assert!(out.report.ok);
    assert!(out.report.changed);
    assert!(!String::from_utf8_lossy(&out.pdf_bytes).contains("SECRETPAT"));
}

#[test]
fn preserves_active_xobject_when_content_stream_is_in_objstm() {
    let o1 = b"<< /Type /Catalog /Pages 2 0 R >> ";
    let o2 = b"<< /Type /Pages /Kids [3 0 R] /Count 1 >> ";
    let o3 = b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /XObject << /Im1 5 0 R >> >> >> ";
    let o4 = b"<< /Length 26 >>\nstream\nq 30 0 0 30 80 95 cm /Im1 Do Q\nendstream ";
    let o5 = b"<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1 >>\nstream\nx\nendstream ";
    let parts: &[&[u8]] = &[o1, o2, o3, o4, o5];
    let mut header = String::new();
    let mut offset = 0usize;
    for (idx, part) in parts.iter().enumerate() {
        let _ = write!(header, "{} {offset} ", idx + 1);
        offset += part.len();
    }
    let mut stm = header.as_bytes().to_vec();
    for part in parts {
        stm.extend_from_slice(part);
    }
    let compressed = zlib_deflate(&stm);
    let mut objstm = format!(
        "<< /Type /ObjStm /N {} /First {} /Filter /FlateDecode /Length {} >>\nstream\n",
        parts.len(),
        header.len(),
        compressed.len()
    )
    .into_bytes();
    objstm.extend_from_slice(&compressed);
    objstm.extend_from_slice(b"\nendstream");

    let mut pdf = b"%PDF-1.7\n".to_vec();
    let obj_off = pdf.len();
    pdf.extend_from_slice(b"6 0 obj\n");
    pdf.extend_from_slice(&objstm);
    pdf.extend_from_slice(b"\nendobj\n");
    let xref_off = pdf.len();
    pdf.extend_from_slice(b"xref\n0 7\n0000000000 65535 f \n");
    for _ in 1..=5 {
        pdf.extend_from_slice(b"0000000000 65535 f \n");
    }
    pdf.extend_from_slice(format!("{obj_off:010} 00000 n \n").as_bytes());
    pdf.extend_from_slice(
        format!("trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n{xref_off}\n%%EOF\n").as_bytes(),
    );

    let out = scrub_and_verify_redacted_pdf(&pdf, &req_scrub(&["SECRET"]));
    assert!(out.report.ok);
    assert!(out.report.changed);
    let text = String::from_utf8_lossy(&out.pdf_bytes);
    assert!(text.contains("/Im1 5 0 R"), "live /Im1 ref must be kept");
    assert!(
        text.contains("/Subtype /Image"),
        "live image obj must be kept"
    );
}

#[test]
fn preserve_metadata_keeps_only_metadata_bearing_unused_resources() {
    let xmp = "<x:xmpmeta>KEEP-IMG-META</x:xmpmeta>";
    let meta_img = stream_obj(
        "/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Metadata 6 0 R",
        "m",
    );
    let plain_img = stream_obj(
        "/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8",
        "p",
    );
    let pat = stream_obj(
        "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 100 40] /XStep 100 /YStep 40",
        "BT /F0 20 Tf 10 12 Td (SECRETPAT) Tj ET",
    );
    let pdf = build_classic_pdf(&[
        "<< /Type /Catalog /Pages 2 0 R >>".into(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /XObject << /ImMeta 5 0 R /ImPlain 7 0 R >> /Shading << /ShPlain 8 0 R >> /Pattern << /P1 9 0 R >> >> >>".into(),
        stream_obj("", "q 0 0 0 rg 10 10 80 30 re f Q"),
        meta_img,
        stream_obj("/Type /Metadata /Subtype /XML", xmp),
        plain_img,
        "<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 10 10] >>".into(),
        pat,
    ]);
    let mut req = req_scrub(&["SECRETPAT"]);
    req.preserve_metadata = true;
    let out = scrub_and_verify_redacted_pdf(&pdf, &req);
    assert!(out.report.ok);
    assert!(out.report.changed);
    let text = String::from_utf8_lossy(&out.pdf_bytes);
    assert!(
        text.contains("/ImMeta"),
        "unused XObject with /Metadata must stay"
    );
    assert!(text.contains("KEEP-IMG-META"), "XMP stream must stay");
    assert!(
        !text.contains("/ImPlain"),
        "unused XObject without /Metadata must be pruned"
    );
    assert!(
        !text.contains("/ShPlain"),
        "unused Shading without /Metadata must be pruned"
    );
    assert!(!text.contains("/P1"), "unused Pattern must be pruned");
    assert!(!text.contains("SECRETPAT"));
}

fn encode_ascii85(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    for chunk in data.chunks(4) {
        if chunk.len() == 4 && chunk == [0, 0, 0, 0] {
            out.push(b'z');
            continue;
        }
        let mut buf = [0u8; 4];
        buf[..chunk.len()].copy_from_slice(chunk);
        let mut val = u32::from_be_bytes(buf);
        let mut digits = [0u8; 5];
        for d in digits.iter_mut().rev() {
            *d = b'!' + u8::try_from(val % 85).unwrap_or(0);
            val /= 85;
        }
        out.extend_from_slice(&digits[..=chunk.len()]);
    }
    out.extend_from_slice(b"~>");
    out
}

fn encode_lzw_literals(data: &[u8]) -> Vec<u8> {
    let (mut bits, mut bit_count, mut out) = (0u32, 0u8, Vec::new());
    let mut push9 = |code: u16| {
        bits = (bits << 9) | u32::from(code);
        bit_count += 9;
        while bit_count >= 8 {
            bit_count -= 8;
            out.push(u8::try_from((bits >> bit_count) & 0xff).unwrap_or(0));
        }
    };
    push9(256); // CLEAR
    let mut emitted = 0usize;
    for &b in data {
        if emitted == 200 {
            push9(256);
            emitted = 0;
        }
        push9(u16::from(b));
        emitted += 1;
    }
    push9(257); // EOI
    if bit_count > 0 {
        out.push(u8::try_from((bits << (8 - bit_count)) & 0xff).unwrap_or(0));
    }
    out
}

fn stream_obj_bytes(dict_extra: &str, data: &[u8]) -> Vec<u8> {
    let mut out = format!("<< /Length {} {dict_extra} >>\nstream\n", data.len()).into_bytes();
    out.extend_from_slice(data);
    out.extend_from_slice(b"\nendstream");
    out
}

#[test]
fn detects_korean_tounicode_cmap_in_local_and_inherited_pattern_fonts() {
    // Glyph codes: <0001> -> 홍 (D64D), <0002> -> 길 (AE38), <0003> -> 동 (B3D9)
    let cmap = concat!(
        "/CIDInit /ProcSet findresource begin\n",
        "1 begincodespacerange <0000> <FFFF> endcodespacerange\n",
        "3 beginbfchar\n",
        "<0001> <D64D>\n<0002> <AE38>\n<0003> <B3D9>\n",
        "endbfchar\nendcmap"
    );
    let local_pat = stream_obj(
        "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 120 40] /XStep 120 /YStep 40 /Resources << /Font << /F1 6 0 R >> >>",
        "BT /F1 16 Tf 10 10 Td <000100020003> Tj ET",
    );
    let inherited_pat = stream_obj(
        "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 120 40] /XStep 120 /YStep 40",
        "BT /F1 16 Tf 10 10 Td [<0001> -10 <0002> <0003>] TJ ET",
    );
    let pdf = build_classic_pdf(&[
        "<< /Type /Catalog /Pages 2 0 R >>".into(),
        "<< /Type /Pages /Kids [3 0 R 8 0 R] /Count 2 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Pattern << /P1 5 0 R >> >> >>".into(),
        stream_obj("", "/Pattern cs /P1 scn 0 0 80 40 re f"),
        local_pat,
        "<< /Type /Font /Subtype /Type0 /Encoding /Identity-H /ToUnicode 7 0 R >>".into(),
        stream_obj("", cmap),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 9 0 R /Resources << /Font << /F1 6 0 R >> /Pattern << /P2 10 0 R >> >> >>".into(),
        stream_obj("", "/Pattern cs /P2 scn 0 0 80 40 re f"),
        inherited_pat,
    ]);
    let out = scrub_and_verify_redacted_pdf(&pdf, &req_scrub(&["홍길동"]));
    assert!(out.report.ok);
    assert_eq!(out.report.remaining_locations.len(), 2);
    assert_eq!(out.report.remaining_locations[0].kind, "pattern");
    assert_eq!(out.report.remaining_locations[0].page_index, Some(0));
    assert_eq!(out.report.remaining_locations[1].kind, "pattern");
    assert_eq!(out.report.remaining_locations[1].page_index, Some(1));
}

#[test]
fn detects_pattern_text_across_ascii85_lzw_and_chained_filters() {
    let raw = b"BT /F0 16 Tf 10 10 Td (SECRETPAT) Tj ET";
    let a85 = encode_ascii85(raw);
    let lzw = encode_lzw_literals(raw);
    let chained = encode_ascii85(&zlib_deflate(raw));

    let objs: Vec<Vec<u8>> = vec![
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Kids [3 0 R 6 0 R 8 0 R] /Count 3 >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Pattern << /P1 5 0 R >> >> >>".to_vec(),
        stream_obj_bytes("", b"/Pattern cs /P1 scn 0 0 80 40 re f"),
        stream_obj_bytes("/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 120 40] /XStep 120 /YStep 40 /Filter /ASCII85Decode", &a85),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Pattern << /P1 7 0 R >> >> >>".to_vec(),
        stream_obj_bytes("/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 120 40] /XStep 120 /YStep 40 /Filter /LZWDecode", &lzw),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Pattern << /P1 9 0 R >> >> >>".to_vec(),
        stream_obj_bytes("/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 120 40] /XStep 120 /YStep 40 /Filter [/ASCII85Decode /FlateDecode]", &chained),
    ];
    let pdf = build_classic_pdf_bytes(&objs);
    let out = scrub_and_verify_redacted_pdf(&pdf, &req_scrub(&["SECRETPAT"]));
    assert!(out.report.ok);
    assert_eq!(out.report.remaining_locations.len(), 3);
    assert_eq!(out.report.remaining_locations[0].page_index, Some(0));
    assert_eq!(out.report.remaining_locations[1].page_index, Some(1));
    assert_eq!(out.report.remaining_locations[2].page_index, Some(2));
}
