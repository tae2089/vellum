import { zlibDeflateSync } from "../../packages/core/dist/pdf-flate.js";

// The inline image has binary RGB samples. Keep the content string at one
// character per byte when compressing the page and computing xref offsets.
function bytes(text: string) {
  return Uint8Array.from(text, (char) => char.charCodeAt(0));
}

function stream(text: string) {
  const compressed = zlibDeflateSync(bytes(text));
  const data = String.fromCharCode(...compressed);
  return `<< /Filter /FlateDecode /Length ${data.length} >>\nstream\n${data}\nendstream`;
}

function circle(x: number, radius: number) {
  const y = 180;
  const d = Math.round(0.552285 * radius);
  return [
    `${x + radius} ${y} m`,
    `${x + radius} ${y + d} ${x + d} ${y + radius} ${x} ${y + radius} c`,
    `${x - d} ${y + radius} ${x - radius} ${y + d} ${x - radius} ${y} c`,
    `${x - radius} ${y - d} ${x - d} ${y - radius} ${x} ${y - radius} c`,
    `${x + d} ${y - radius} ${x + radius} ${y - d} ${x + radius} ${y} c h`,
  ].join(" ");
}

function proofSheet() {
  const amber = String.fromCharCode(246, 177, 45).repeat(4);
  return [
    "1 g 0 0 540 360 re f",
    "0.12 g 36 298 6 25 re f",
    "BT /F1 26 Tf 54 301 Td (Color proof) Tj ET",
    "BT /F1 10 Tf 368 306 Td (VELLUM   /   PRINT SERIES) Tj ET",
    "0.13 g 36 74 468 202 re f",
    "0.56 G 0.75 w",
    ...[126, 270, 414].map((x) => `${circle(x, 54)} S`),
    `q 0.85 0.25 0 0.10 k ${circle(126, 48)} f Q`,
    `q /Spot cs 1 scn ${circle(270, 48)} f Q`,
    `q ${circle(414, 48)} W n 96 0 0 96 366 132 cm`,
    "BI /W 2 /H 2 /CS /RGB /BPC 8 ID",
    amber,
    "EI Q",
    "1 g",
    "BT /F1 12 Tf 108 97 Td (CMYK) Tj ET",
    "BT /F1 12 Tf 239 97 Td (Separation) Tj ET",
    "BT /F1 12 Tf 386 97 Td (Inline RGB) Tj ET",
    "0.24 g BT /F2 11 Tf 391 38 Td (Output comparison) Tj ET",
    "",
  ].join("\n");
}

/** The three swatches are centered at (126,180), (270,180), and (414,180).
 * The optional Indexed chip is at (44,318) in top-left render coordinates. */
export function grayscalePdf(unsupported = false): Uint8Array {
  const spot =
    "/Spot [/Separation /Coral /DeviceRGB << /FunctionType 2 /Domain [0 1] /C0 [1 1 1] /C1 [0.94 0.20 0.32] /N 1 >>]";
  const indexed = unsupported ? "/Palette [/Indexed /DeviceRGB 1 <FFFFFF16B578>]" : "";
  const chip = unsupported ? "/Palette cs 1 scn" : "0.24 g";
  const label = unsupported ? "Indexed control" : "Process and spot inks";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 540 360] /Contents [4 0 R 7 0 R] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> /ColorSpace << ${spot} ${indexed} >> >> >>`,
    stream(proofSheet()),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    stream(`q ${chip} 36 34 16 16 re f Q\n0.14 g BT /F1 11 Tf 62 38 Td (${label}) Tj ET`),
  ];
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
  return bytes(pdf);
}
