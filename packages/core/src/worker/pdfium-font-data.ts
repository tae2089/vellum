import { parseCmapTable } from "../fonts/sfnt-cmap.js";
import type { MountedCustomFont } from "./pdfium-fonts.js";

const HANGUL_CHARSET = 129;
const CODEPAGE_BIT_CHARSETS: ReadonlyArray<readonly [number, number]> = [
  [19, HANGUL_CHARSET], // Korean (Wansung, CP949)
  [21, 130], // Korean Johab
  [17, 128], // Japanese Shift-JIS
  [18, 134], // Chinese Simplified GB2312
  [20, 136], // Chinese Traditional Big5
  [1, 238], // Latin 2 Eastern Europe
  [2, 204], // Cyrillic
  [3, 161], // Greek
  [4, 162], // Turkish
  [5, 177], // Hebrew
  [6, 178], // Arabic
  [7, 186], // Baltic
  [8, 163], // Vietnamese
  [0, 0], // Latin 1 ANSI
];

// PDFium requests either an entire single-face SFNT or a specific table
// (four-byte big-endian tag). Keep table slices in JS until PDFium copies them.
export interface PdfFace {
  font: MountedCustomFont;
  hangul: boolean;
  charsets: number[];
  name: Uint8Array;
  tables: Map<number, Uint8Array>;
}

function readOs2Charsets(os2: Uint8Array | undefined, hangul: boolean): number[] {
  const found: number[] = [];
  if (hangul) found.push(HANGUL_CHARSET);
  if (os2 && os2.length >= 82) {
    const dv = new DataView(os2.buffer, os2.byteOffset, os2.byteLength);
    const version = dv.getUint16(0);
    if (version >= 1) {
      const range1 = dv.getUint32(78);
      for (const [bit, charset] of CODEPAGE_BIT_CHARSETS) {
        if ((range1 & (1 << bit)) !== 0 && !found.includes(charset)) {
          found.push(charset);
        }
      }
    }
  }
  return found.length > 0 ? found : [0];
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
  const charsets = readOs2Charsets(tables.get(0x4f532f32), hangul);
  return { font, hangul, charsets, name: new TextEncoder().encode(`${font.family}\0`), tables };
}
