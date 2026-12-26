export const budget = {
  note: "Budget memo ($& + $$)",
  resource: "Studio estimates [Q2] ($& + $$)",
  original: { fileName: "Budget ($& + $$) [Q2].txt", content: "Design 4200\nMaterials 2800\n" },
  added: { fileName: "Review ($& + $$) [Q2].txt", content: "Allocated 7000\nAvailable 3000\n" },
  uri: "https://example.com/review",
  field: "Review code",
  value: "Studio [Q2] ($& + $$)",
  header: "PROJECT REVIEW",
  footer: "Budget register [Q2]",
  bates: "BUD-001",
};

function literal(text: string) {
  return `(${text.replaceAll("(", "\\(").replaceAll(")", "\\)")})`;
}

function dashboard() {
  const text = (x: number, y: number, size: number, value: string, font = "Body") =>
    `BT /${font} ${size} Tf ${x} ${y} Td ${literal(value)} Tj ET`;
  return [
    "0.06 0.17 0.26 rg 0 552 612 184 re f",
    "0.39 0.86 0.75 rg 54 696 28 4 re f",
    text(92, 694, 11, "STUDIO    /    PROJECT FINANCE", "Heading"),
    "1 g",
    text(52, 634, 38, "Quarterly budget", "Heading"),
    "/Span /Memo BDC",
    text(54, 592, 16, budget.resource),
    "EMC",
    "0.08 0.19 0.28 rg",
    text(54, 493, 14, "Allocated", "Heading"),
    text(466, 493, 22, "$7,000", "Heading"),
    "0.88 0.92 0.93 rg 54 452 504 18 re f",
    "0.04 0.54 0.51 rg 54 452 352.8 18 re f",
    "0.08 0.19 0.28 rg",
    text(54, 421, 13, "70% committed"),
    text(439, 421, 13, "$10,000 total"),
    "0.93 0.97 0.97 rg 54 278 504 100 re f",
    "0.04 0.54 0.51 rg 54 278 5 100 re f",
    "0.08 0.19 0.28 rg",
    text(78, 346, 11, "PROJECT NOTES", "Heading"),
    text(78, 306, 19, budget.note),
    text(54, 218, 14, budget.field, "Heading"),
    "0.86 0.91 0.93 RG 1 w 54 150 250 36 re S",
    "0.14 0.33 0.72 rg",
    text(387, 162, 14, "Open review record", "Heading"),
    "0.86 0.91 0.93 RG 54 91 m 558 91 l S",
  ].join("\n");
}

export function editValuesPdf(): Uint8Array {
  const body = dashboard();
  const original = budget.original;
  const name = literal(original.fileName);
  // Keep the rectangle in a separate object so editing the inline note tests
  // literal string preservation independently of nested annotation arrays.
  const note = `<< /Type /Annot /Subtype /Text /Name /Comment /Contents ${literal(budget.note)} /Rect 8 0 R >>`;
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [${name} 6 0 R] >> >> /AF [6 0 R] /AcroForm << /Fields [] /DR << /Font << /Helv 4 0 R >> >> /DA (/Helv 13 Tf 0 g) >> >>`,
    `<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /Body 4 0 R /Heading 9 0 R >> /Properties << /Memo << /ActualText ${literal(budget.resource)} >> >> >> >>`,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R /Annots [${note}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
    `<< /Type /Filespec /F ${name} /AFRelationship /Source /EF << /F 7 0 R >> >>`,
    `<< /Type /EmbeddedFile /Subtype /text#2Fplain /Length ${original.content.length} >>\nstream\n${original.content}\nendstream`,
    "[506 306 530 330]",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  const count = objects.length + 1;
  pdf += `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

// Keep each incremental result available for the demo and independent Worker reopens.
export async function editValuesPdfSteps(distBase: string) {
  const api: typeof import("../../packages/core/src/index.js") = await import(
    /* @vite-ignore */ `${distBase}index.js`
  );
  const { appendPdfA3Attachments }: typeof import("../../packages/core/src/pdf-a3-names.js") =
    await import(/* @vite-ignore */ `${distBase}pdf-a3-names.js`);
  const source = editValuesPdf();
  const links = api.saveLinksToPdf(source, [
    { pageIndex: 0, rect: [368, 150, 544, 186], uri: budget.uri },
  ]);
  const form = api.appendAcroFormFieldsToPdf(
    links,
    [
      {
        id: "review",
        pageIndex: 0,
        type: "text",
        name: budget.field,
        defaultValue: budget.value,
        rect: { left: 54 / 612, top: 606 / 792, width: 250 / 612, height: 36 / 792 },
      },
    ],
    [{ width: 612, height: 792 }],
  );
  const attachments = appendPdfA3Attachments(form, [
    {
      fileName: budget.added.fileName,
      relationship: "Supplement",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode(budget.added.content),
    },
  ]);
  const { bytes: bates } = api.applyHeadersFootersAndBates(attachments, {
    headerLeft: budget.header,
    footerLeft: budget.footer,
    prefix: "BUD-",
    digits: 3,
    marginPt: 32,
    fontSize: 12,
  });
  return { source, links, form, attachments, bates };
}
