export function buildTwoLayerPdfBytes(hideBlue = false): Buffer {
  const pageStream =
    "/OC /L1 BDC 0.88 0.16 0.16 rg 40 480 220 210 re f EMC\n" +
    "/OC /L2 BDC 0.12 0.36 0.90 rg 320 480 220 210 re f EMC\n";
  const objs = [
    `1 0 obj\n<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [4 0 R 5 0 R] /D << /BaseState /ON /OFF [${hideBlue ? "5 0 R" : ""}] /Order [4 0 R 5 0 R] >> >> >>\nendobj\n`,
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Properties << /L1 4 0 R /L2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /OCG /Name (Red Layer) >>\nendobj\n",
    "5 0 obj\n<< /Type /OCG /Name (Blue Layer) >>\nendobj\n",
    `6 0 obj\n<< /Length ${pageStream.length} >>\nstream\n${pageStream}endstream\nendobj\n`,
  ];
  let out = "%PDF-1.7\n";
  const offs = [0];
  for (const o of objs) {
    offs.push(out.length);
    out += o;
  }
  const xref = out.length;
  out += `xref\n0 ${offs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offs.length; i++) out += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${offs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "ascii");
}
