export type MarkerPage = {
  marker: string;
  width: number;
  height: number;
  rotation: 0 | 90 | 180 | 270;
  color: [number, number, number];
};

// MediaBox dimensions are in points before /Rotate is applied.
export const sourceA: MarkerPage[] = [
  { marker: "ALPHA101", width: 360, height: 240, rotation: 0, color: [0, 102, 153] },
  { marker: "BRAVO202", width: 280, height: 400, rotation: 90, color: [204, 51, 0] },
  { marker: "CLOUD303", width: 420, height: 300, rotation: 180, color: [102, 51, 204] },
];

export const sourceB: MarkerPage[] = [
  { marker: "DELTA404", width: 300, height: 460, rotation: 270, color: [0, 153, 102] },
  { marker: "EMBER505", width: 380, height: 260, rotation: 0, color: [204, 0, 102] },
];

function pageContent({ width, height, rotation, marker, color }: MarkerPage): string {
  if (!/^[A-Z0-9]+$/.test(marker)) throw new RangeError("Expected an ASCII page identifier");
  const rgb = color.map((channel) => (channel / 255).toFixed(6)).join(" ");
  // Draw the token upright in the top quarter of the displayed page.
  const displayWidth = rotation % 180 === 0 ? width : height;
  const displayHeight = rotation % 180 === 0 ? height : width;
  const transform = {
    0: "1 0 0 1 0 0",
    90: `0 1 -1 0 ${width} 0`,
    180: `-1 0 0 -1 ${width} ${height}`,
    270: `0 -1 1 0 0 ${height}`,
  }[rotation];
  const fontSize = Math.min(24, displayHeight / 8, (displayWidth * 0.7) / marker.length);
  const left = (displayWidth - marker.length * fontSize * 0.65) / 2;
  const commands = [
    "q",
    `${rgb} rg`,
    `${(width * 2) / 5} ${(height * 2) / 5} ${width / 5} ${height / 5} re f`,
    `${transform} cm`,
    "0.08 0.14 0.24 rg",
    `BT /F1 ${fontSize} Tf ${left} ${displayHeight * 0.75} Td (${marker}) Tj ET`,
    "Q",
  ].join("\n");
  return `<< /Length ${commands.length} >>\nstream\n${commands}\nendstream`;
}

export function markerPdf(pages: readonly MarkerPage[]): Uint8Array {
  if (!pages.length) throw new RangeError("Expected at least one page");
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${kids}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  ];
  for (const page of pages) {
    const { width, height, rotation } = page;
    const contentId = objects.length + 2;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Rotate ${rotation} /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`,
      pageContent(page),
    );
  }

  // All content is ASCII, so string offsets equal byte offsets.
  let pdf = "%PDF-1.7\n";
  const rows = ["0000000000 65535 f \n"];
  for (const [index, body] of objects.entries()) {
    rows.push(`${String(pdf.length).padStart(10, "0")} 00000 n \n`);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const start = pdf.length;
  pdf += `xref\n0 ${rows.length}\n${rows.join("")}`;
  pdf += `trailer\n<< /Size ${rows.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}
