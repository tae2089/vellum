export const pageTitles = ["Project brief", "Design review", "Final approval"];

const stages = [
  { color: "0.05 0.23 0.25", label: "Scope", note: "Set the goals for the new studio layout." },
  { color: "0.10 0.23 0.42", label: "Review", note: "Check clearances around the workstations." },
  { color: "0.20 0.22 0.40", label: "Release", note: "Send the approved drawings to the team." },
];

function contentStream(index: number, depth: number) {
  const { color, label, note } = stages[index];
  const content = [
    `${color} rg 0 608 612 184 re f`,
    "0.32 0.84 0.72 rg 52 728 38 5 re f",
    "BT /F1 12 Tf 52 697 Td (VELLUM    /    PROJECT NOTES) Tj ET",
    `BT /F1 12 Tf 508 697 Td (0${index + 1}  /  03) Tj ET`,
    "1 g",
    `BT /F1 34 Tf 52 638 Td (${pageTitles[index]}) Tj ET`,
    "0.10 0.18 0.25 rg",
    `BT /F1 21 Tf 52 544 Td (${label}) Tj ET`,
    "0.93 0.96 0.97 rg 52 416 508 94 re f",
    `${color} rg 52 416 5 94 re f`,
    `BT /F1 17 Tf 74 457 Td (${note}) Tj ET`,
    ...stages.map(
      (_, i) => `${i <= index ? color : "0.86 0.89 0.91"} rg ${52 + i * 172} 354 164 6 re f`,
    ),
    "0.31 0.40 0.46 rg",
    "BT /F1 11 Tf 52 327 Td (STUDIO LAYOUT) Tj ET",
    `BT /F1 11 Tf 426 327 Td (PAGE TREE DEPTH  ${depth}) Tj ET`,
  ].join("\n");
  return `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
}

/** Both the root /Pages and the three terminal /Page leaves count toward depth. */
export function traversalPdf(depth: number, withAttachment = false): Buffer {
  if (!Number.isInteger(depth) || depth < 2)
    throw new RangeError("Expected a page tree depth of at least two");
  const pageIds = [5, 3, 4];
  const parents = [2, ...Array.from({ length: depth - 2 }, (_, index) => 10 + index)];
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "",
    "",
    "",
    "",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...pageIds.map((_, index) => contentStream(index, depth)),
  ];
  // /Kids defines viewing order. The first page is stored after the other two.
  for (const [index, id] of pageIds.entries()) {
    objects[id - 1] =
      `<< /Type /Page /Parent ${parents.at(-1)} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 6 0 R >> >> /Contents ${7 + index} 0 R >>`;
  }
  for (const [index, id] of parents.entries()) {
    const parent = index ? ` /Parent ${parents[index - 1]} 0 R` : "";
    const children = index === parents.length - 1 ? pageIds : [parents[index + 1]];
    const kids = children.map((child) => `${child} 0 R`).join(" ");
    objects[id - 1] = `<< /Type /Pages${parent} /Kids [${kids}] /Count 3 >>`;
  }
  if (withAttachment) {
    const stream = objects.push("<< /Type /EmbeddedFile /Length 3 >>\nstream\nABC\nendstream");
    const spec = objects.push(`<< /Type /Filespec /F (plan.txt) /EF << /F ${stream} 0 R >> >>`);
    const annotation = objects.push(
      `<< /Type /Annot /Subtype /FileAttachment /FS ${spec} 0 R /Rect [30 45 50 65] >>`,
    );
    objects[4] = objects[4].replace("/Type /Page", `/Type /Page /Annots [${annotation} 0 R]`);
  }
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
