import { zlibDeflateSync } from "../../packages/core/dist/pdf-flate.js";

const encoder = new TextEncoder();

function gradient() {
  const pixels = new Uint8Array(720 * 480 * 3);
  for (let y = 0; y < 480; y++) {
    const v = y / 479;
    for (let x = 0; x < 720; x++) {
      const u = x / 719;
      const i = (y * 720 + x) * 3;
      pixels[i] = Math.round(12 + 220 * v + 16 * u);
      pixels[i + 1] = Math.round(177 - 92 * u - 28 * v);
      pixels[i + 2] = Math.round(216 + 32 * u - 144 * v);
    }
  }
  return pixels;
}

function artwork() {
  const ops = [
    "1 g 0 0 540 360 re f",
    "0.07 0.67 0.79 rg 36 298 6 25 re f",
    "0.07 0.16 0.26 rg",
    "BT /F1 26 Tf 54 301 Td (Gradient proof) Tj ET",
    "BT /F1 10 Tf 368 306 Td (VELLUM   /   PRINT STUDIO) Tj ET",
    "0.07 0.14 0.22 rg 36 74 468 212 re f",
    "0.23 0.34 0.43 RG 0.75 w",
    "64 180 m 154 180 l S 386 180 m 476 180 l S",
    "270 90 m 270 106 l S 270 254 m 270 270 l S",
    "0.66 0.81 0.86 RG 1 w",
    "182 230 m 182 244 l 196 244 l S 344 244 m 358 244 l 358 230 l S",
    "182 130 m 182 116 l 196 116 l S 344 116 m 358 116 l 358 130 l S",
    "1 g 190 124 160 112 re f",
    "q 144 0 0 96 198 132 cm /Gradient Do Q",
    "0.07 0.16 0.26 rg",
    "BT /F1 12 Tf 36 38 Td (Image placement) Tj ET",
    "BT /F2 11 Tf 394 38 Td (144 x 96 pt    /    RGB) Tj ET",
  ];
  // Registration ticks and a strip of colors sampled along the diagonal.
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    const color = [12 + 236 * t, 177 - 120 * t, 216 - 112 * t]
      .map((channel) => (channel / 255).toFixed(4))
      .join(" ");
    const h = i % 4 === 0 ? 12 : 5;
    ops.push(`${color} rg ${199 + 16 * i} 36 14 12 re f`);
    for (const x of [69 + 10 * i, 391 + 10 * i]) {
      ops.push(`${x} ${180 - h / 2} m ${x} ${180 + h / 2} l S`);
    }
  }
  return zlibDeflateSync(encoder.encode(ops.join("\n")));
}

/** One 540 x 360 pt page. The 720 x 480 RGB image occupies 144 x 96 pt. */
export function imagePlacementPdf(compressedImage: boolean): Uint8Array {
  const content = artwork();
  const pixels = gradient();
  const image = compressedImage ? zlibDeflateSync(pixels) : pixels;
  const filter = compressedImage ? "/Filter /FlateDecode " : "";
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let size = 0;
  function push(chunk: Uint8Array | string) {
    const bytes = typeof chunk === "string" ? encoder.encode(chunk) : chunk;
    chunks.push(bytes);
    size += bytes.length;
  }
  function object(body: string, data?: Uint8Array) {
    offsets.push(size);
    push(`${offsets.length} 0 obj\n${body}\n`);
    if (data) {
      push("stream\n");
      push(data);
      push("\nendstream\n");
    }
    push("endobj\n");
  }

  push("%PDF-1.7\n%");
  push(new Uint8Array([0xe2, 0xe3, 0xcf, 0xd3, 10]));
  object("<< /Type /Catalog /Pages 2 0 R >>");
  object("<< /Type /Pages /Count 1 /Kids [3 0 R] >>");
  object(
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 540 360] /Resources << /Font << /F1 7 0 R /F2 8 0 R >> /XObject << /Gradient 5 0 R >> >> /Contents 4 0 R >>",
  );
  object(`<< /Filter /FlateDecode /Length ${content.length} >>`, content);
  object(
    `<< /Type /XObject /Subtype /Image /Width 720 /Height 480 /ColorSpace /DeviceRGB /BitsPerComponent 8 ${filter}/Length 6 0 R >>`,
    image,
  );
  object(String(image.length));
  object("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");
  object("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const xref = size;
  const count = offsets.length + 1;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (const offset of offsets) push(`${String(offset).padStart(10, "0")} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const output = new Uint8Array(size);
  let cursor = 0;
  for (const chunk of chunks) {
    output.set(chunk, cursor);
    cursor += chunk.length;
  }
  return output;
}
