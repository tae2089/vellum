const pageWidth = 540;
const pageHeight = 360;
const pageIndex = 1;
const scale = 2;

export interface StampBox {
  width: number;
  height: number;
}

// A cover and a label sheet. The original streams contain no text, and the
// second page keeps light registration marks well outside the code's quiet zone.
function labelSheets(): Uint8Array {
  const cover = [
    "0.07 0.21 0.30 rg 0 0 540 360 re f",
    "0.34 0.85 0.72 rg 40 310 64 6 re f",
    "0.96 0.98 0.99 rg 40 44 130 88 re f 204 44 130 142 re f 368 44 130 196 re f",
  ].join("\n");
  const sheet = [
    "1 g 0 0 540 360 re f",
    "0.76 0.93 0.89 rg 32 330 56 5 re f",
    "0.89 0.93 0.96 rg 96 330 412 5 re f",
  ].join("\n");
  const page = (contents: number) =>
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << >> /Contents ${contents} 0 R >>`;
  const stream = (content: string) =>
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 2 /Kids [3 0 R 5 0 R] >>",
    page(4),
    stream(cover),
    page(6),
    stream(sheet),
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((body, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  const size = objects.length + 1;
  pdf += `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

export async function renderBarcodePage(
  apiUrl: string,
  kind: "qr" | "code128",
  payload: string,
  box: StampBox = kind === "qr" ? { width: 200, height: 200 } : { width: 360, height: 100 },
): Promise<{ width: number; height: number; pixels: Uint8ClampedArray }> {
  const { PdfWorkerClient, stampBarcodeOnPdf }: typeof import("../../packages/core/src/index.js") =
    await import(/* @vite-ignore */ apiUrl);
  // Version 1 has 21 modules plus two blank modules per edge in the stamp.
  // With a 200 pt square at 2x, each module occupies exactly 16 pixels.
  const client = new PdfWorkerClient();
  try {
    const stamped = stampBarcodeOnPdf(labelSheets(), {
      kind,
      pageIndex,
      payload,
      x: (pageWidth - box.width) / 2,
      y: (pageHeight - box.height) / 2,
      ...box,
    });
    await client.init(new URL("/vellum-assets/wasm", location.href).href);
    await client.open(stamped, "sheets.pdf");
    const saved = await client.saveDocument();
    await client.close();
    const { pages } = await client.open(saved, "printed.pdf");
    const sheet = pages[pageIndex];
    if (pages.length !== 2 || sheet?.width !== pageWidth || sheet.height !== pageHeight) {
      throw new Error("Unexpected label sheet size after saving");
    }
    const width = pageWidth * scale;
    const height = pageHeight * scale;
    const pixels = await client.render(pageIndex, width, height, 0);
    if (pixels.length !== width * height * 4) throw new Error("Incomplete label sheet render");
    return { width, height, pixels };
  } finally {
    client.dispose();
  }
}
