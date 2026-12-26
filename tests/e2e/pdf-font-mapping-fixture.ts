function stream(body: string) {
  return `<< /Length ${body.length} >>\nstream\n${body}\nendstream`;
}

// "한" uses the second value of an incrementing range. "글" is a single mapping.
// The extra entry in the limit case is exactly one above the two-byte CID maximum.
function toUnicode(invalid: boolean) {
  return [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /VellumSample-UCS def",
    "/CMapType 2 def",
    "1 begincodespacerange",
    "<0000> <FFFF>",
    "endcodespacerange",
    `${invalid ? 2 : 1} beginbfchar`,
    "<0202> <AE00>",
    ...(invalid ? ["<010000> <D55C>"] : []),
    "endbfchar",
    "1 beginbfrange",
    "<0010> <0011> <D55B>",
    "endbfrange",
    "endcmap",
    "CMapName currentdict /CMap defineresource pop",
    "end",
    "end",
  ].join("\n");
}

/** 600 × 320 pt. Two 120 pt cells, x = 180 and 300, baseline 220 pt from the top. */
export function mappingPdf(invalid = false): Buffer {
  const content = [
    "0.05 0.23 0.25 rg 0 0 600 320 re f",
    "0.30 0.83 0.72 rg 116 278 54 8 re f",
    "0.95 0.98 0.97 rg 116 42 368 236 re f",
    "0.72 0.84 0.83 RG 1 w 166 100 m 434 100 l S",
    "0.05 0.19 0.23 rg",
    "BT /F1 120 Tf 180 100 Td <00110202> Tj ET",
  ].join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 320] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    stream(content),
    "<< /Type /Font /Subtype /Type0 /BaseFont /VellumSample-Regular /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>",
    "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /VellumSample-Regular /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 8 0 R /DW 1000 /CIDToGIDMap /Identity >>",
    stream(toUnicode(invalid)),
    "<< /Type /FontDescriptor /FontName /VellumSample-Regular /Flags 4 /FontBBox [0 -100 1000 900] /Ascent 900 /Descent -100 /CapHeight 720 /ItalicAngle 0 /StemV 80 >>",
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((body, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const start = pdf.length;
  const size = objects.length + 1;
  pdf += `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(pdf, "ascii");
}
