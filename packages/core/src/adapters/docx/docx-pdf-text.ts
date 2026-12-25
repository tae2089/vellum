import type { LayoutLine } from "./docx-layout.js";
import { hexToRgb01 } from "./docx-pdf-draw.js";
import {
  type EmbeddedTtfMetrics,
  encodeTextWithTtf,
  rasterizeRunToPdfImage,
} from "./docx-pdf-font.js";

export interface PdfExportCtx {
  ttf: EmbeddedTtfMetrics | null;
  gidToUnicode: Map<number, number>;
  missingChars: Set<string>;
  useCanvasRaster: boolean;
  rasterCounter: number;
  pageXObjects: string[];
  addStreamObj: (dict: string, data: Uint8Array) => number;
}

export function isSupportedPdfCodePoint(cp: number): boolean {
  return (
    (cp >= 0x20 && cp <= 0x7e) ||
    (cp >= 0xa0 && cp <= 0xff) ||
    (cp >= 0x0370 && cp <= 0x03ff) ||
    (cp >= 0x1100 && cp <= 0x11ff) ||
    (cp >= 0x2000 && cp <= 0x206f) ||
    (cp >= 0x20a0 && cp <= 0x20cf) ||
    (cp >= 0x2150 && cp <= 0x21ff) ||
    (cp >= 0x2200 && cp <= 0x22ff) ||
    (cp >= 0x2460 && cp <= 0x26ff) ||
    (cp >= 0x3000 && cp <= 0x303f) ||
    (cp >= 0x3130 && cp <= 0x318f) ||
    (cp >= 0x3300 && cp <= 0x33ff) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xff00 && cp <= 0xffef)
  );
}

export function pdfEscapeAscii(input: string): string {
  let out = "";
  for (const ch of input) {
    if (ch === "\\" || ch === "(" || ch === ")") out += `\\${ch}`;
    else out += ch;
  }
  return out;
}

export function pdfHexUtf16Be(input: string, withBom: boolean): string {
  let hex = withBom ? "FEFF" : "";
  for (let i = 0; i < input.length; i++) {
    hex += input.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return `<${hex}>`;
}

export function sanitizePdfText(raw: string, missingChars?: Set<string>): string {
  const clean = raw.replaceAll("\t", "    ").replace(/[\r\n]/g, "");
  let out = "";
  for (const ch of clean) {
    const cp = ch.codePointAt(0) ?? 0;
    if (isSupportedPdfCodePoint(cp)) out += ch;
    else {
      missingChars?.add(ch);
      out += "?";
    }
  }
  return out;
}

export function encodePdfTextRun(
  raw: string,
  ctx?: PdfExportCtx,
): { font: "/F1" | "/F2"; literal: string } {
  const clean = sanitizePdfText(raw, ctx?.missingChars);
  let asciiOnly = true;
  for (const ch of clean) {
    if ((ch.codePointAt(0) ?? 0) > 0x7e) {
      asciiOnly = false;
      break;
    }
  }
  if (asciiOnly) return { font: "/F1", literal: `(${pdfEscapeAscii(clean)})` };
  if (ctx?.ttf) {
    return {
      font: "/F2",
      literal: encodeTextWithTtf(clean, ctx.ttf, ctx.gidToUnicode, ctx.missingChars),
    };
  }
  return { font: "/F2", literal: pdfHexUtf16Be(clean, false) };
}

export function splitMixedRunChunks(
  raw: string,
  missingChars?: Set<string>,
): Array<{ text: string; ascii: boolean }> {
  const clean = sanitizePdfText(raw, missingChars);
  const chunks: Array<{ text: string; ascii: boolean }> = [];
  for (const ch of clean) {
    const ascii = (ch.codePointAt(0) ?? 0) <= 0x7e;
    const prev = chunks.at(-1);
    if (prev && prev.ascii === ascii) prev.text += ch;
    else chunks.push({ text: ch, ascii });
  }
  return chunks;
}

export function emitNonAsciiPdfChunk(
  cmds: string[],
  chunkText: string,
  run: LayoutLine["runs"][number],
  cursorX: number,
  y: number,
  effSize: number,
  colorHex: string,
  ctx: PdfExportCtx,
): void {
  const [r, g, b] = hexToRgb01(colorHex);
  if (ctx.ttf) {
    const literal = encodeTextWithTtf(chunkText, ctx.ttf, ctx.gidToUnicode, ctx.missingChars);
    const boldCjk = run.style.bold;
    cmds.push(
      `BT /F2 ${effSize.toFixed(1)} Tf ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg ${boldCjk ? "2 Tr 0.35 w " : ""}1 0 0 1 ${cursorX.toFixed(2)} ${y.toFixed(2)} Tm ${literal} Tj${boldCjk ? " 0 Tr" : ""} ET`,
    );
    return;
  }
  if (ctx.useCanvasRaster) {
    const name = `Gl${ctx.rasterCounter++}`;
    const raster = rasterizeRunToPdfImage(chunkText, run.style, colorHex, name, ctx.addStreamObj);
    if (raster) {
      ctx.pageXObjects.push(`/${raster.name} ${raster.objId} 0 R`);
      cmds.push(
        `q ${raster.widthPt.toFixed(2)} 0 0 ${raster.heightPt.toFixed(2)} ${cursorX.toFixed(2)} ${(y - raster.yShiftPt).toFixed(2)} cm /${raster.name} Do Q`,
      );
      cmds.push(
        `BT /F2 ${effSize.toFixed(1)} Tf 3 Tr 1 0 0 1 ${cursorX.toFixed(2)} ${y.toFixed(2)} Tm ${pdfHexUtf16Be(chunkText, false)} Tj 0 Tr ET`,
      );
      return;
    }
  }
  const boldCjk = run.style.bold;
  cmds.push(
    `BT /F2 ${effSize.toFixed(1)} Tf ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg ${boldCjk ? "2 Tr 0.35 w " : ""}1 0 0 1 ${cursorX.toFixed(2)} ${y.toFixed(2)} Tm ${pdfHexUtf16Be(chunkText, false)} Tj${boldCjk ? " 0 Tr" : ""} ET`,
  );
}

export function serializePdfObjects(
  objects: Uint8Array[],
  infoObjId: number,
  encoder: TextEncoder,
): Uint8Array {
  const parts: Uint8Array[] = [encoder.encode("%PDF-1.4\n")];
  let byteLen = parts[0]?.byteLength ?? 0;
  const offsets: number[] = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(byteLen);
    const prefix = encoder.encode(`${i + 1} 0 obj\n`);
    const objBytes = objects[i] ?? new Uint8Array(0);
    const suffix = encoder.encode("\nendobj\n");
    parts.push(prefix, objBytes, suffix);
    byteLen += prefix.byteLength + objBytes.byteLength + suffix.byteLength;
  }
  const xrefOffset = byteLen;
  let xref = `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  const tail = encoder.encode(
    `${xref}trailer\n<< /Size ${offsets.length} /Root 1 0 R /Info ${infoObjId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );
  parts.push(tail);
  const out = new Uint8Array(byteLen + tail.byteLength);
  let cursor = 0;
  for (const part of parts) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }
  return out;
}
