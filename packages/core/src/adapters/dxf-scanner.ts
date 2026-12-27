import type { DxfPoint } from "./dxf-parser.js";
import { MAX_DXF_TEXT_LENGTH } from "./dxf-text.js";

export interface DxfCursor {
  text: string;
  pos: number;
  len: number;
  code: number;
  value: string;
  hasPeek: boolean;
}

function readLine(cursor: DxfCursor): string | null {
  if (cursor.pos >= cursor.len) return null;
  const nl = cursor.text.indexOf("\n", cursor.pos);
  const end = nl === -1 ? cursor.len : nl;
  const lineEnd = end > cursor.pos && cursor.text.charCodeAt(end - 1) === 13 ? end - 1 : end;
  const line = cursor.text.slice(cursor.pos, lineEnd);
  cursor.pos = nl === -1 ? cursor.len : nl + 1;
  return line;
}

export function nextDxfPair(cursor: DxfCursor): boolean {
  if (cursor.hasPeek) {
    cursor.hasPeek = false;
    return true;
  }
  while (cursor.pos < cursor.len) {
    const codeLine = readLine(cursor);
    if (codeLine === null) return false;
    const valLine = readLine(cursor);
    if (valLine === null) return false;
    const code = Number.parseInt(codeLine.trim(), 10);
    if (Number.isFinite(code)) {
      cursor.code = code;
      cursor.value = valLine;
      return true;
    }
  }
  return false;
}

export interface EntityFields {
  kind: string;
  layer: string;
  name: string;
  text: string;
  textChunks: string[];
  textChunkLen: number;
  textTruncated: boolean;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  hasPt2: boolean;
  x3: number;
  y3: number;
  hasPt3: boolean;
  x4: number;
  y4: number;
  hasPt4: boolean;
  r: number;
  hasR: boolean;
  startDeg: number;
  endDeg: number;
  hasEndDeg: boolean;
  sx: number;
  hasSx: boolean;
  sy: number;
  hasSy: boolean;
  colSpacing: number;
  rowSpacing: number;
  flags: number;
  rows: number;
  hAlign: number;
  vAlign: number;
  colorIndex: number;
  hasColor: boolean;
  trueColor: number;
  hasTrueColor: boolean;
  isInvisible: boolean;
  inPaperSpace: boolean;
  ex: number;
  ey: number;
  ez: number;
  bulge: number;
  verts: DxfPoint[];
  bulges: number[];
  pendingX: number | null;
}

export function createEntityFields(): EntityFields {
  return {
    kind: "",
    layer: "",
    name: "",
    text: "",
    textChunks: [],
    textChunkLen: 0,
    textTruncated: false,
    x1: 0,
    y1: 0,
    x2: 0,
    y2: 0,
    hasPt2: false,
    x3: 0,
    y3: 0,
    hasPt3: false,
    x4: 0,
    y4: 0,
    hasPt4: false,
    r: 1,
    hasR: false,
    startDeg: 0,
    endDeg: 360,
    hasEndDeg: false,
    sx: 1,
    hasSx: false,
    sy: 1,
    hasSy: false,
    colSpacing: 0,
    rowSpacing: 0,
    flags: 0,
    rows: 1,
    hAlign: 0,
    vAlign: 0,
    colorIndex: 256,
    hasColor: false,
    trueColor: 0,
    hasTrueColor: false,
    isInvisible: false,
    inPaperSpace: false,
    ex: 0,
    ey: 0,
    ez: 1,
    bulge: 0,
    verts: [],
    bulges: [],
    pendingX: null,
  };
}

export function resetEntityFields(f: EntityFields, kind: string): void {
  f.kind = kind;
  f.layer = "";
  f.name = "";
  f.text = "";
  f.textChunks.length = 0;
  f.textChunkLen = 0;
  f.textTruncated = false;
  f.x1 = 0;
  f.y1 = 0;
  f.x2 = 0;
  f.y2 = 0;
  f.hasPt2 = false;
  f.x3 = 0;
  f.y3 = 0;
  f.hasPt3 = false;
  f.x4 = 0;
  f.y4 = 0;
  f.hasPt4 = false;
  f.r = 1;
  f.hasR = false;
  f.startDeg = 0;
  f.endDeg = 360;
  f.hasEndDeg = false;
  f.sx = 1;
  f.hasSx = false;
  f.sy = 1;
  f.hasSy = false;
  f.colSpacing = 0;
  f.rowSpacing = 0;
  f.flags = 0;
  f.rows = 1;
  f.hAlign = 0;
  f.vAlign = 0;
  f.colorIndex = 256;
  f.hasColor = false;
  f.trueColor = 0;
  f.hasTrueColor = false;
  f.isInvisible = false;
  f.inPaperSpace = false;
  f.ex = 0;
  f.ey = 0;
  f.ez = 1;
  f.bulge = 0;
  f.verts.length = 0;
  f.bulges.length = 0;
  f.pendingX = null;
}

export function pushBoundedTextChunk(f: EntityFields, raw: string): void {
  const remaining = MAX_DXF_TEXT_LENGTH - f.textChunkLen;
  if (remaining <= 0) {
    f.textTruncated = true;
    return;
  }
  const slice = raw.length > remaining ? raw.slice(0, remaining) : raw;
  if (raw.length > remaining) f.textTruncated = true;
  f.textChunks.push(slice);
  f.textChunkLen += slice.length;
}
