import { zlibDeflateSync } from "../../packages/core/dist/pdf-flate.js";

const encoder = new TextEncoder();
const panel = "0.10 0.30 0.50";
const amber = "1 0.666667 0.20";

function stream(data: Uint8Array, entries = "") {
  const compressed = zlibDeflateSync(data);
  const binary = String.fromCharCode(...compressed);
  return `<< ${entries} /Length ${binary.length} /Filter /FlateDecode >>\nstream\n${binary}\nendstream`;
}

// The page paints the blue panel and the masked image in separate content
// streams. The two swatches below them serve as opaque color references.
function background() {
  return [
    "1 g 0 0 540 360 re f",
    `${amber} rg 36 298 6 25 re f`,
    "0.07 0.16 0.26 rg",
    "BT /F1 26 Tf 54 301 Td (Opacity study) Tj ET",
    "BT /F1 10 Tf 368 306 Td (VELLUM   /   COLOR PROOF) Tj ET",
    `${panel} rg 36 74 468 202 re f`,
    "",
  ].join("\n");
}

function ring(x: number) {
  // Four Bezier segments around a circle of radius 54 pt.
  return [
    `${x + 54} 180 m`,
    `${x + 54} 210 ${x + 30} 234 ${x} 234 c`,
    `${x - 30} 234 ${x - 54} 210 ${x - 54} 180 c`,
    `${x - 54} 150 ${x - 30} 126 ${x} 126 c`,
    `${x + 30} 126 ${x + 54} 150 ${x + 54} 180 c S`,
  ].join(" ");
}

function overlay() {
  return [
    "q 432 0 0 144 54 108 cm /Sample Do Q",
    "0.48 0.69 0.84 RG 1 w",
    ring(126),
    ring(270),
    ring(414),
    "1 g",
    "BT /F1 13 Tf 117 96 Td (0%) Tj ET",
    "BT /F1 13 Tf 257 96 Td (50%) Tj ET",
    "BT /F1 13 Tf 397 96 Td (100%) Tj ET",
    `${panel} rg 36 34 16 16 re f`,
    `${amber} rg 161 34 16 16 re f`,
    "0.07 0.16 0.26 rg",
    "BT /F1 11 Tf 61 38 Td (Background) Tj ET",
    "BT /F1 11 Tf 186 38 Td (Overlay) Tj ET",
    "BT /F2 11 Tf 402 38 Td (Soft mask samples) Tj ET",
  ].join("\n");
}

function imagePair() {
  const width = 432;
  const height = 144;
  const pixels = new Uint8Array(width * height * 3);
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i++) {
    pixels.set([255, 170, 51], i * 3);
    const x = i % width;
    const y = Math.floor(i / width);
    const distance = Math.hypot((x % 144) + 0.5 - 72, y + 0.5 - 72);
    const alpha = x < 144 ? 0 : x < 288 ? 128 : 255;
    mask[i] = Math.round(alpha * Math.max(0, Math.min(1, 48.5 - distance)));
  }
  const image = `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /BitsPerComponent 8`;
  return [
    stream(pixels, `${image} /ColorSpace /DeviceRGB /SMask 7 0 R`),
    stream(mask, `${image} /ColorSpace /DeviceGray`),
  ];
}

/** One 540 x 360 pt sheet, sampled at 1 pixel per point in the PDFium Worker. */
export function colorWorkPdf(): Uint8Array {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 540 360] /Contents [4 0 R 5 0 R] /Resources << /Font << /F1 8 0 R /F2 9 0 R >> /XObject << /Sample 6 0 R >> >> >>",
    stream(encoder.encode(background())),
    stream(encoder.encode(overlay())),
    ...imagePair(),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  // Each character represents a single byte, including in the compressed data.
  let pdf = "%PDF-1.7\n%\xe2\xe3\xcf\xd3\n";
  const offsets = objects.map((body, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  const size = objects.length + 1;
  pdf += `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(pdf, (char) => char.charCodeAt(0));
}
