/** One word across two lines, then the same word on a single line. */
export function buildSearchOrderPdf() {
  // The two margin rules and divider are paths, so the only selectable text is the sample.
  const stream = [
    "0.85 0.89 0.93 rg 56 230 408 1 re f",
    "0.14 0.43 0.58 rg 72 291 4 90 re f 72 99 4 40 re f",
    "0.08 0.16 0.24 rg",
    "BT /F1 42 Tf 112 350 Td (coop) Tj",
    "0 -54 Td (erate) Tj",
    "0 -192 Td (cooperate) Tj ET",
    "",
  ].join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 520 480] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const entries = ["0000000000 65535 f "];
  for (const [index, body] of objects.entries()) {
    entries.push(`${String(pdf.length).padStart(10, "0")} 00000 n `);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const offset = pdf.length;
  pdf += `xref\n0 ${entries.length}\n${entries.join("\n")}\n`;
  pdf += `trailer\n<< /Size ${entries.length} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
  return Buffer.from(pdf, "ascii");
}
