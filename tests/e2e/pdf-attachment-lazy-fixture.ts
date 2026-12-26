import { deflateSync } from "node:zlib";

const brief = "Confirm the drawing dimensions and send the review notes to the design team.";

export const attachmentSamples = [
  { fileName: "brief.txt", content: brief },
  { fileName: "brief-copy.txt", content: brief },
  { fileName: "schedule.txt", content: "Monday: review drawings. Wednesday: publish the release." },
];

function pageContent(count: number) {
  return [
    "0.05 0.23 0.25 rg 0 602 612 190 re f",
    "0.30 0.83 0.72 rg 52 728 38 5 re f",
    "BT /F1 12 Tf 52 697 Td (VELLUM    /    PROJECT RECORD) Tj ET",
    "1 g",
    "BT /F1 34 Tf 52 638 Td (Review package) Tj ET",
    "0.10 0.18 0.25 rg",
    "BT /F1 20 Tf 52 542 Td (Supporting documents) Tj ET",
    "0.92 0.97 0.96 rg 52 428 508 84 re f",
    "0.03 0.43 0.38 rg 52 428 5 84 re f",
    `BT /F1 18 Tf 78 464 Td (${count} attached files) Tj ET`,
  ].join("\n");
}

function stream(data: string, entries = "") {
  return `<< ${entries} /Length ${data.length} >>\nstream\n${data}\nendstream`;
}

/** The two brief entries have distinct file specifications pointing at one compressed stream. */
export function lazyAttachmentPdf(count = 3): Buffer {
  const objects = [
    "",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    stream(pageContent(count)),
  ];
  const names: string[] = [];
  const streams = new Map<string, number>();
  for (let i = 0; i < count; i++) {
    const { fileName, content } = attachmentSamples[i] ?? {
      fileName: `summary-${String(i + 1).padStart(3, "0")}.txt`,
      content: `Review summary ${i + 1}`,
    };
    let id = streams.get(content);
    if (!id) {
      const compressed = deflateSync(content).toString("latin1");
      id = objects.push(
        stream(
          compressed,
          `/Type /EmbeddedFile /Subtype /text#2Fplain /Filter /FlateDecode /Params << /Size ${content.length} >>`,
        ),
      );
      streams.set(content, id);
    }
    const spec = objects.push(`<< /Type /Filespec /F (${fileName}) /EF << /F ${id} 0 R >> >>`);
    names.push(`(${fileName}) ${spec} 0 R`);
  }
  objects[0] = `<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [${names.sort().join(" ")}] >> >> >>`;
  let pdf = "%PDF-1.7\n%\xE2\xE3\xCF\xD3\n";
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
  return Buffer.from(pdf, "latin1");
}
