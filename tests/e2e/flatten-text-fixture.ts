import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";

export const sheet = { width: 640, height: 420, rotations: [0, 90, 180, 270] } as const;
export const box = { width: 272, height: 106, fontSize: 22 };
export const labels = [
  { x: 32, y: 104, caption: "English / line breaks", text: "LUMEN\n  AUTUMN SKY\nPARK" },
  { x: 336, y: 104, caption: "Korean / line breaks", text: "봄\n  밤하늘에 별이\n큰 나무" },
  { x: 32, y: 260, caption: "English / wrap", text: "WILLOW MEADOW WINDOW SPARROW RIDGE" },
  {
    x: 336,
    y: 260,
    caption: "Korean / wrap",
    text: "봄바람이불면숲속에서작은새들이아침을노래합니다",
  },
];

// A grayscale sheet keeps the colored annotations distinguishable in a pixel scan.
// The PDF's /Rotate is intrinsic. Compensate in the original artwork so all
// four sheets have identical visual coordinates in the viewer.
export function flattenTextPdf([x, y]: [number, number] = [0, 0]): Uint8Array {
  const kids = sheet.rotations.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count 4 /Kids [${kids}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (const angle of sheet.rotations) {
    const w = angle % 180 ? sheet.height : sheet.width;
    const h = angle % 180 ? sheet.width : sheet.height;
    const transform = {
      0: `1 0 0 1 ${x} ${y}`,
      90: `0 1 -1 0 ${x + w} ${y}`,
      180: `-1 0 0 -1 ${x + w} ${y + h}`,
      270: `0 -1 1 0 ${x} ${y + h}`,
    }[angle];
    const content = [
      "q",
      `${transform} cm`,
      "0.14 g 0 360 640 60 re f",
      "1 g BT /F1 24 Tf 32 382 Td (Text layout) Tj ET",
      `0.86 g BT /F1 12 Tf 490 386 Td (ROTATION   ${angle} deg) Tj ET`,
      "0.38 g",
      ...labels.map(
        (label) =>
          `BT /F1 13 Tf ${label.x} ${sheet.height - label.y + 9} Td (${label.caption}) Tj ET`,
      ),
      "0.78 g 32 32 576 1 re f",
      "Q",
    ].join("\n");
    const boxes = `/MediaBox [0 0 ${w + x * 2} ${h + y * 2}] /CropBox [${x} ${y} ${x + w} ${y + h}]`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R ${boxes} /Rotate ${angle} /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
  }
  let pdf = "%PDF-1.7\n";
  const rows = ["0000000000 65535 f \n"];
  for (const [i, object] of objects.entries()) {
    rows.push(`${String(pdf.length).padStart(10, "0")} 00000 n \n`);
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const start = pdf.length;
  pdf += `xref\n0 ${rows.length}\n${rows.join("")}trailer\n<< /Size ${rows.length} /Root 1 0 R >>\n`;
  return new TextEncoder().encode(`${pdf}startxref\n${start}\n%%EOF\n`);
}

export async function addLayoutText(host: VellumViewerElement): Promise<void> {
  const engine = host.getEngine();
  for (const pageIndex of sheet.rotations.keys()) {
    for (const [index, label] of labels.entries()) {
      await engine.addAnnotation({
        id: `layout-${pageIndex}-${index}`,
        pageIndex,
        rect: {
          x: label.x / sheet.width,
          y: label.y / sheet.height,
          width: box.width / sheet.width,
          height: box.height / sheet.height,
        },
        color: index % 2 ? { r: 0, g: 102, b: 126, a: 255 } : { r: 195, g: 49, b: 21, a: 255 },
        author: null,
        createdAt: null,
        kind: { type: "freeText", text: label.text, fontSize: box.fontSize },
      });
    }
  }
  await host.syncAnnotations();
  await host.updateComplete;
}
