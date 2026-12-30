// ASCII-only objects and streams keep the xref offsets equal to string lengths.
function stream(content: string) {
  return `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
}

function reviewPage() {
  const text = (font: string, size: number, x: number, y: number, value: string) =>
    `BT /${font} ${size} Tf ${x} ${y} Td (${value}) Tj ET`;
  return [
    "0.98 0.98 0.96 rg 0 0 540 360 re f",
    "0.07 0.20 0.28 rg 0 293 540 67 re f",
    "0.31 0.82 0.73 rg 0 293 9 67 re f",
    text("F2", 12, 48, 322, "VELLUM"),
    "1 1 1 rg",
    text("F1", 11, 400, 322, "REVIEW   /   01"),
    "0.07 0.20 0.28 rg",
    text("F2", 33, 48, 234, "Project review"),
    text("F1", 13, 48, 205, "Record the reviewer before sharing this document."),
    "0.10 0.40 0.39 rg",
    text("F2", 10, 48, 151, "REVIEW OWNER"),
    "1 1 1 rg 48 103 272 35 re f",
    "0.62 0.73 0.72 RG 0.8 w 48 103 272 35 re S",
    "0.79 0.82 0.81 RG 48 60 m 492 60 l S",
    "0.30 0.39 0.41 rg",
    text("F1", 10, 48, 35, "Vellum test"),
    text("F1", 10, 408, 35, "Sample form"),
  ].join("\n");
}

export function editMetadataPdf(xfa: boolean | string = false): Buffer {
  const form = xfa ? " /AcroForm << /Fields [] /XFA 8 0 R >>" : "";
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R${form} >>`,
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 540 360] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
    stream(reviewPage()),
    "<< /Title (Project review) /Author (Vellum test) >>",
  ];
  if (xfa) {
    objects.push(
      stream(
        typeof xfa === "string"
          ? xfa
          : '<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><template><subform>' +
              '<field name="reviewOwner" x="49pt" y="223pt" w="270pt" h="32pt">' +
              "<ui><textEdit/></ui></field></subform></template></xdp:xdp>",
      ),
    );
  }

  let pdf = "%PDF-1.7\n";
  const rows = ["0000000000 65535 f \n"];
  for (const [index, body] of objects.entries()) {
    const id = index + 1;
    const gen = id === 7 ? 3 : 0;
    rows.push(`${String(pdf.length).padStart(10, "0")} ${String(gen).padStart(5, "0")} n \n`);
    pdf += `${id} ${gen} obj\n${body}\nendobj\n`;
  }
  const start = pdf.length;
  const ids = "[<00112233445566778899AABBCCDDEEFF> <FFEEDDCCBBAA99887766554433221100>]";
  pdf += `xref\n0 ${rows.length}\n${rows.join("")}`;
  pdf += `trailer\n<< /Size ${rows.length} /Root 1 0 R /Info 7 3 R /ID ${ids} >>\n`;
  return Buffer.from(`${pdf}startxref\n${start}\n%%EOF\n`, "ascii");
}
