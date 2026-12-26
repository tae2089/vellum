import { deflateSync } from "node:zlib";

function pageContent(title: string, edition: "A" | "B") {
  return [
    "0.05 0.23 0.25 rg 0 602 612 190 re f",
    "0.30 0.83 0.72 rg 52 728 38 5 re f",
    `BT /F1 12 Tf 52 697 Td (VELLUM    /    PROJECT RECORD    /    ${edition}) Tj ET`,
    "1 g",
    `BT /F1 34 Tf 52 638 Td (${title}) Tj ET`,
    "0.10 0.18 0.25 rg",
    "BT /F1 21 Tf 52 542 Td (Review status) Tj ET",
    "0.93 0.96 0.97 rg 52 428 508 84 re f",
    "/OC /Review BDC",
    "0.03 0.43 0.38 rg 52 428 5 84 re f",
    `BT /F1 18 Tf 76 464 Td (${edition === "A" ? "Ready for review" : "Review complete"}) Tj ET`,
    "EMC",
  ].join("\n");
}

/** A one-page PDF with an OCG and file specification in the same small object stream. */
export function objectStreamPdf(edition: "A" | "B" = "A"): Buffer {
  const [title, name, filename, data] =
    edition === "A"
      ? ["Project overview", "Annotations", "notes.txt", "ABC"]
      : ["Final approval", "Approvals", "approval.txt", "XYZ"];
  const layer = `<< /Type /OCG /Name (${name}) >>\n`;
  const file = `<< /Type /Filespec /F (${filename}) /EF << /F 4 0 R >> >>`;
  const header = `5 0 6 ${layer.length} `;
  const packed = deflateSync(header + layer + file).toString("latin1");
  const catalog = [
    "<< /Type /Catalog /Pages 2 0 R",
    `/Names << /EmbeddedFiles << /Names [(${filename}) 6 0 R] >> >>`,
    "/OCProperties << /OCGs [5 0 R] /D << /BaseState /ON /Order [5 0 R] >> >> >>",
  ].join(" ");
  // Binary pieces use Latin-1 so one string position equals one byte in the PDF.
  let pdf = "%PDF-1.7\n%\xE2\xE3\xCF\xD3\n";
  const stream = (body: string, entries = "") =>
    `<< ${entries} /Length ${body.length} >>\nstream\n${body}\nendstream`;
  // /W [1 4 2] records the object type, offset or stream ID, and generation or index.
  const xref = Buffer.alloc(11 * 7);
  function entry(id: number, type: number, location: number, index: number) {
    xref[id * 7] = type;
    xref.writeUInt32BE(location, id * 7 + 1);
    xref.writeUInt16BE(index, id * 7 + 5);
  }
  function add(id: number, body: string) {
    entry(id, 1, pdf.length, 0);
    pdf += `${id} 0 obj\n${body}\nendobj\n`;
  }
  entry(0, 0, 0, 65535);
  add(1, catalog);
  add(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  add(
    3,
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Properties << /Review 5 0 R >> /Font << /F1 8 0 R >> >> /Contents 9 0 R >>",
  );
  add(4, stream(data, "/Type /EmbeddedFile /Subtype /text#2Fplain"));
  entry(5, 2, 7, 0);
  entry(6, 2, 7, 1);
  add(7, stream(packed, `/Type /ObjStm /N 2 /First ${header.length} /Filter /FlateDecode`));
  add(8, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  add(9, stream(pageContent(title, edition)));
  const start = pdf.length;
  entry(10, 1, start, 0);
  const table = stream(xref.toString("latin1"), "/Type /XRef /Size 11 /Root 1 0 R /W [1 4 2]");
  return Buffer.from(`${pdf}10 0 obj\n${table}\nendobj\nstartxref\n${start}\n%%EOF\n`, "latin1");
}
