type Spelling = "plain" | "escaped";

export const chartTitle = "Studio production";
export const chartCaption = "Guide to /Metadata, /PieceInfo, /Annots and /AcroForm";
export const chartKey = "Labels /Metadata and /M#65tadata";

function chart() {
  const label = (x: number, y: number, size: number, value: string, font = "Body") =>
    `BT /${font} ${size} Tf ${x} ${y} Td (${value}) Tj ET`;
  return [
    "0.10 0.17 0.27 rg 0 574 612 218 re f",
    "0.42 0.88 0.75 rg 52 729 26 5 re f",
    label(90, 727, 12, "WORKSHOP    /    QUARTERLY REPORT", "Bold"),
    "1 g",
    label(50, 660, 39, chartTitle, "Bold"),
    label(52, 615, 15, "Printed editions   /   January to March"),
    "0.10 0.17 0.27 rg",
    label(52, 511, 19, "Completed copies", "Bold"),
    "0.93 0.95 0.96 rg 152 419 345 29 re f 152 349 345 29 re f 152 279 345 29 re f",
    "0.11 0.37 0.67 rg 152 419 276 29 re f",
    "0.06 0.56 0.50 rg 152 349 207 29 re f",
    "0.91 0.55 0.17 rg 152 279 322 29 re f",
    "0.10 0.17 0.27 rg",
    ...["January", "February", "March"].flatMap((month, i) => [
      label(52, 428 - i * 70, 15, month),
      label(515, 428 - i * 70, 16, ["120", "90", "140"][i], "Bold"),
    ]),
    "0.83 0.88 0.90 RG 52 215 m 560 215 l S",
    label(52, 162, 13, "PRODUCTION NOTES", "Bold"),
    label(52, 125, 14, chartCaption),
    label(52, 75, 12, "01     /     PRINT STUDIO"),
  ].join("\n");
}

function stream(content: string, extra = "") {
  return `<< ${extra} /Length ${content.length} >>\nstream\n${content}\nendstream`;
}

export function nameFormsPdf(spelling: Spelling): Uint8Array {
  const escaped = spelling === "escaped";
  const metadata = escaped ? "/M#65tadata" : "/Metadata";
  const pieceInfo = escaped ? "/PieceInf#6f" : "/PieceInfo";
  const annots = escaped ? "/Ann#6Fts" : "/Annots";
  const form = escaped ? "/Acr#6fForm" : "/AcroForm";
  const xml = [
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">',
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    '<rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/">',
    "<xmp:CreatorTool>Studio proof</xmp:CreatorTool>",
    "</rdf:Description></rdf:RDF></x:xmpmeta>",
  ].join("");
  // A non-visual field and a separate note let each cleanup category act
  // independently. None of the chart marks are annotations.
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R ${metadata} 6 0 R ${form} 9 0 R /MetadataVersion (Edition 1) /AcroFormLabel (Review) /StudioKey (${chartKey}) >>`,
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /Body 4 0 R /Bold 11 0 R >> >> /Contents 5 0 R ${annots} [7 0 R] ${pieceInfo} << /Studio << /LastModified (D:20260331) /Private (Print run) >> >> /PieceInfoLabel (Batch) /AnnotsLabel (Notes) >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    stream(chart()),
    stream(xml, "/Type /Metadata /Subtype /XML"),
    "<< /Type /Annot /Subtype /Text /Rect [518 505 538 525] /Contents (Approved proof) >>",
    "<< /FT /Tx /T (Edition) /V (Spring) >>",
    "<< /Fields [8 0 R] /DR << /Font << /Helv 4 0 R >> >> /DA (/Helv 12 Tf 0 g) >>",
    `<< /Title (${chartTitle}) /Author (Print Studio) >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  const size = objects.length + 1;
  pdf += `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${size} /Root 1 0 R /Info 10 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

export async function nameFormsSteps(distBase: string, spelling: Spelling) {
  const api: typeof import("../../packages/core/src/index.js") = await import(
    `${distBase}index.js`
  );
  const source = nameFormsPdf(spelling);
  const clean = (category: "metadata" | "annotations" | "forms") =>
    api.sanitizePdfDocument(source, { categories: [category] }).bytes;
  return {
    source,
    metadata: clean("metadata"),
    annotations: clean("annotations"),
    forms: clean("forms"),
    pdfa2b: api.convertToPdfA2b(source).bytes,
    pdfa3b: api.convertToPdfA3b(source).bytes,
  };
}
