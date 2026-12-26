import { parseCmapTable } from "../fonts/sfnt-cmap.js";
import type { MountedCustomFont } from "./pdfium-fonts.js";

// PDFium requests either an entire single-face SFNT or a specific table
// (four-byte big-endian tag). Keep table slices in JS until PDFium copies them.
export interface PdfFace {
  font: MountedCustomFont;
  hangul: boolean;
  name: Uint8Array;
  tables: Map<number, Uint8Array>;
}

export function readPdfFace(font: MountedCustomFont): PdfFace | undefined {
  const { bytes } = font;
  if (bytes.byteLength < 12 || !font.family.trim() || font.family.includes("\0")) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const type = view.getUint32(0);
  if (type !== 0x00010000 && type !== 0x4f54544f && type !== 0x74727565) return;
  const count = view.getUint16(4);
  if (!count || 12 + 16 * count > bytes.length) return;
  const tables = new Map<number, Uint8Array>();
  for (let i = 0; i < count; i++) {
    const pos = 12 + i * 16;
    const tag = view.getUint32(pos);
    const offset = view.getUint32(pos + 8),
      size = view.getUint32(pos + 12);
    if (offset + size > bytes.length) return;
    tables.set(tag, bytes.subarray(offset, offset + size));
  }
  // Required font header, character map and glyph count.
  const head = tables.get(0x68656164);
  const cmap = tables.get(0x636d6170);
  const maxp = tables.get(0x6d617870);
  if (!head || head.length < 54 || !cmap || !maxp || maxp.length < 6) return;
  const glyphs = new DataView(maxp.buffer, maxp.byteOffset, maxp.byteLength).getUint16(4);
  const map = parseCmapTable(
    view,
    { offset: cmap.byteOffset - bytes.byteOffset, length: cmap.length },
    { min: 0xac00, max: 0xd7a3 },
  );
  const hangul = Array.from(map.values()).some((gid) => gid < glyphs);
  return { font, hangul, name: new TextEncoder().encode(`${font.family}\0`), tables };
}
