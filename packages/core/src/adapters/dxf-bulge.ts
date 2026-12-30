import type { DxfPoint } from "./dxf-parser.js";

export interface Affine2D {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
}

export const IDENTITY_AFFINE: Affine2D = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

export function mulAffine(p: Affine2D, q: Affine2D): Affine2D {
  return {
    a: p.a * q.a + p.c * q.b,
    b: p.b * q.a + p.d * q.b,
    c: p.a * q.c + p.c * q.d,
    d: p.b * q.c + p.d * q.d,
    tx: p.a * q.tx + p.c * q.ty + p.tx,
    ty: p.b * q.tx + p.d * q.ty + p.ty,
  };
}

export function applyAffine(m: Affine2D, x: number, y: number): DxfPoint {
  return { x: m.a * x + m.c * y + m.tx, y: m.b * x + m.d * y + m.ty };
}

export function buildInsertAffine(
  ix: number,
  iy: number,
  scaleX: number,
  scaleY: number,
  rotationDeg: number,
  baseX: number,
  baseY: number,
): Affine2D {
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const a = cos * scaleX;
  const b = sin * scaleX;
  const c = -sin * scaleY;
  const d = cos * scaleY;
  return {
    a,
    b,
    c,
    d,
    tx: ix - (a * baseX + c * baseY),
    ty: iy - (b * baseX + d * baseY),
  };
}

export function normalizeDeg(deg: number): number {
  const mod = deg % 360;
  return mod < 0 ? mod + 360 : mod;
}

/** Tessellates a single polyline segment with non-zero DXF bulge (`42`) into intermediate arc points. (#481) */
export function tessellateBulgeSegment(
  p1: DxfPoint,
  p2: DxfPoint,
  bulge: number,
  out: DxfPoint[],
): void {
  if (Math.abs(bulge) <= 1e-6) {
    out.push(p2);
    return;
  }
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const chord = Math.hypot(dx, dy);
  if (chord <= 1e-6) {
    out.push(p2);
    return;
  }
  const theta = 4 * Math.atan(bulge);
  const halfTheta = theta / 2;
  const sinHalf = Math.sin(halfTheta);
  if (Math.abs(sinHalf) <= 1e-6) {
    out.push(p2);
    return;
  }
  const radius = Math.abs(chord / (2 * sinHalf));
  const cotHalf = Math.cos(halfTheta) / sinHalf;
  const cx = (p1.x + p2.x) / 2 - (dy / 2) * cotHalf;
  const cy = (p1.y + p2.y) / 2 + (dx / 2) * cotHalf;
  const startAngle = Math.atan2(p1.y - cy, p1.x - cx);
  const steps = Math.max(4, Math.min(32, Math.ceil((Math.abs(theta) / (Math.PI / 8)) * 2)));
  for (let s = 1; s < steps; s++) {
    const a = startAngle + (theta * s) / steps;
    out.push({ x: cx + radius * Math.cos(a), y: cy + radius * Math.sin(a) });
  }
  out.push(p2);
}

/** Expands vertex + bulge arrays into smooth polyline vertices. (#481) */
export function expandPolylineBulges(
  vertices: readonly DxfPoint[],
  bulges: readonly number[],
  closed: boolean,
): DxfPoint[] {
  if (vertices.length < 2) return [...vertices];
  const hasBulge = bulges.some((b) => Math.abs(b) > 1e-6);
  if (!hasBulge) return [...vertices];
  const out: DxfPoint[] = [];
  const first = vertices[0];
  if (first) out.push(first);
  for (let i = 0; i < vertices.length - 1; i++) {
    const p1 = vertices[i];
    const p2 = vertices[i + 1];
    if (p1 && p2) tessellateBulgeSegment(p1, p2, bulges[i] ?? 0, out);
  }
  if (closed && vertices.length >= 2) {
    const last = vertices[vertices.length - 1];
    const lastBulge = bulges[vertices.length - 1] ?? 0;
    if (last && first && Math.abs(lastBulge) > 1e-6) {
      const closing: DxfPoint[] = [];
      tessellateBulgeSegment(last, first, lastBulge, closing);
      // Drop duplicate final point equal to `first` because `closed: true` closes the loop.
      if (closing.length > 0) closing.pop();
      out.push(...closing);
    }
  }
  return out;
}

import { decodeRawLatin1 } from "../pdf-raw-latin1.js";

const CODEPAGE_MAP = new Map<string, string>([
  ["ANSI_874", "windows-874"],
  ["ANSI_932", "shift_jis"],
  ["ANSI_936", "gbk"],
  ["ANSI_949", "euc-kr"],
  ["ANSI_950", "big5"],
  ["ANSI_1250", "windows-1250"],
  ["ANSI_1251", "windows-1251"],
  ["ANSI_1252", "windows-1252"],
  ["ANSI_1253", "windows-1253"],
  ["ANSI_1254", "windows-1254"],
  ["ANSI_1255", "windows-1255"],
  ["ANSI_1256", "windows-1256"],
  ["ANSI_1257", "windows-1257"],
  ["ANSI_1258", "windows-1258"],
  ["ISO8859_1", "iso-8859-1"],
  ["ISO8859-1", "iso-8859-1"],
  ["ISO8859_2", "iso-8859-2"],
  ["ISO8859-2", "iso-8859-2"],
  ["ISO8859_5", "iso-8859-5"],
  ["ISO8859-5", "iso-8859-5"],
  ["ISO8859_7", "iso-8859-7"],
  ["ISO8859-7", "iso-8859-7"],
  ["ISO8859_8", "iso-8859-8"],
  ["ISO8859-8", "iso-8859-8"],
  ["ISO8859_9", "iso-8859-9"],
  ["ISO8859-9", "iso-8859-9"],
  ["UTF8", "utf-8"],
  ["UTF-8", "utf-8"],
  ["US_ASCII", "utf-8"],
  ["ASCII", "utf-8"],
  ["MAC_ROMAN", "macintosh"],
]);

const MAX_DXF_HEADER_SCAN_BYTES = 128 * 1024;

function extractDxfHeaderSlice(bytes: Uint8Array): string {
  const head = decodeRawLatin1(
    bytes.subarray(0, Math.min(bytes.length, MAX_DXF_HEADER_SCAN_BYTES)),
  );
  const endsec = /(?:^|[\r\n])\s*0[\r\n]+\s*ENDSEC\b/i.exec(head);
  return endsec ? head.slice(0, endsec.index + endsec[0].length) : head;
}

/** Decodes raw DXF bytes: AutoCAD 2007+ (`AC1021`+) always uses UTF-8; older versions respect `$DWGCODEPAGE` (#481, #594). */
export function decodeDxfBytes(bytes: Uint8Array): { text: string; warnings: string[] } {
  const warnings: string[] = [];
  const asciiHead = extractDxfHeaderSlice(bytes);
  const verMatch = /\$ACADVER[\r\n]+\s*1[\r\n]+AC(\d{4})/i.exec(asciiHead);
  const verNum = verMatch?.[1] ? Number.parseInt(verMatch[1], 10) : 0;
  if (verNum >= 1021) {
    return { text: new TextDecoder("utf-8", { fatal: false }).decode(bytes), warnings };
  }
  const cpMatch = /\$DWGCODEPAGE[\r\n]+\s*3[\r\n]+([^\r\n]+)/i.exec(asciiHead);
  const rawCodepage = cpMatch?.[1]?.trim().toUpperCase();
  if (!rawCodepage) {
    return { text: new TextDecoder("utf-8", { fatal: false }).decode(bytes), warnings };
  }
  const charset = CODEPAGE_MAP.get(rawCodepage);
  if (!charset) {
    warnings.push(`Unknown DXF $DWGCODEPAGE "${rawCodepage}"; fell back to UTF-8.`);
    return { text: new TextDecoder("utf-8", { fatal: false }).decode(bytes), warnings };
  }
  try {
    return { text: new TextDecoder(charset, { fatal: false }).decode(bytes), warnings };
  } catch {
    warnings.push(`Unsupported DXF codepage decoder "${charset}"; fell back to UTF-8.`);
    return { text: new TextDecoder("utf-8", { fatal: false }).decode(bytes), warnings };
  }
}
