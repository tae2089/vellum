import { decodeDxfBytes, expandPolylineBulges } from "./dxf-bulge.js";
import {
  createEntityFields,
  type DxfCursor,
  type EntityFields,
  nextDxfPair,
  resetEntityFields,
} from "./dxf-scanner.js";
import { expandInsertItems } from "./dxf-transform.js";

export { decodeDxfBytes };

export interface DxfPoint {
  x: number;
  y: number;
}

export type DxfEntity =
  | { kind: "line"; layer?: string; x1: number; y1: number; x2: number; y2: number }
  | { kind: "circle"; layer?: string; cx: number; cy: number; r: number }
  | {
      kind: "arc";
      layer?: string;
      cx: number;
      cy: number;
      r: number;
      startDeg: number;
      endDeg: number;
    }
  | { kind: "lwpolyline"; layer?: string; points: DxfPoint[]; closed: boolean }
  | { kind: "text"; layer?: string; x: number; y: number; height: number; text: string };

export interface DxfInsertRef {
  kind: "insert";
  blockName: string;
  layer?: string;
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotationDeg: number;
  colCount?: number;
  rowCount?: number;
  colSpacing?: number;
  rowSpacing?: number;
}

export type RawDxfItem = DxfEntity | DxfInsertRef;

export interface DxfBlockDef {
  name: string;
  baseX: number;
  baseY: number;
  items: RawDxfItem[];
}

export interface ParsedDxfDocument {
  entities: DxfEntity[];
  unsupportedEntities: Record<string, number>;
  warnings: string[];
}

const STRUCTURAL_TAGS = new Set([
  "SECTION",
  "ENDSEC",
  "EOF",
  "BLOCK",
  "ENDBLK",
  "SEQEND",
  "VERTEX",
]);

function applyCoordPair(f: EntityFields, code: number, v: number): void {
  if (code === 10) {
    if (f.kind === "LWPOLYLINE") f.pendingX = v;
    else f.x1 = v;
    return;
  }
  if (f.kind === "LWPOLYLINE" && f.pendingX !== null) {
    f.verts.push({ x: f.pendingX, y: v });
    f.bulges.push(0);
    f.pendingX = null;
  } else f.y1 = v;
}

function applyFieldCode(f: EntityFields, code: number, raw: string): void {
  switch (code) {
    case 1:
      f.textChunks.push(raw);
      if (!f.text) f.text = raw.trim();
      return;
    case 3:
      f.textChunks.push(raw);
      return;
    case 2:
      if (!f.name) f.name = raw.trim();
      return;
    case 8:
      if (!f.layer) f.layer = raw.trim();
      return;
    case 10:
    case 20: {
      const v = Number.parseFloat(raw);
      if (Number.isFinite(v)) applyCoordPair(f, code, v);
      return;
    }
    default:
      applyNumericCode(f, code, Number.parseFloat(raw), Number.parseInt(raw.trim(), 10));
  }
}

function applyNumericCode(f: EntityFields, code: number, num: number, intVal: number): void {
  if (code === 70 && Number.isFinite(intVal)) {
    f.flags = intVal;
    return;
  }
  if (code === 71 && Number.isFinite(intVal)) {
    f.rows = intVal;
    return;
  }
  if (!Number.isFinite(num)) return;
  switch (code) {
    case 11:
      f.x2 = num;
      break;
    case 21:
      f.y2 = num;
      break;
    case 40:
      f.r = num;
      f.hasR = true;
      break;
    case 41:
      f.sx = num;
      f.hasSx = true;
      break;
    case 42:
      if (f.kind === "LWPOLYLINE" && f.bulges.length > 0) f.bulges[f.bulges.length - 1] = num;
      else {
        f.bulge = num;
        f.sy = num;
        f.hasSy = true;
      }
      break;
    case 44:
      f.colSpacing = num;
      break;
    case 45:
      f.rowSpacing = num;
      break;
    case 50:
      f.startDeg = num;
      break;
    case 51:
      f.endDeg = num;
      f.hasEndDeg = true;
      break;
    case 210:
      f.ex = num;
      break;
    case 220:
      f.ey = num;
      break;
    case 230:
      f.ez = num;
      break;
  }
}

function cleanMtext(raw: string): string {
  return raw
    .replace(/\\p[^;]*;/g, "")
    .replace(/\\P/g, " ")
    .replace(/\\[A-Za-z][^;]*;/g, "")
    .replace(/[{}]/g, "")
    .replace(/%%d/gi, "°")
    .replace(/%%c/gi, "Ø")
    .replace(/%%p/gi, "±")
    .trim();
}

function buildInsertFromFields(
  f: EntityFields,
  withLayer: <T extends object>(base: T) => T,
): RawDxfItem | null {
  if (!f.name) return null;
  const colCount = Math.max(1, f.flags || 1);
  const rowCount = Math.max(1, f.rows || 1);
  return withLayer({
    kind: "insert" as const,
    blockName: f.name,
    x: f.x1,
    y: f.y1,
    scaleX: f.hasSx ? f.sx : 1,
    scaleY: f.hasSy ? f.sy : 1,
    rotationDeg: f.startDeg,
    ...(colCount > 1 ? { colCount, colSpacing: f.colSpacing } : {}),
    ...(rowCount > 1 ? { rowCount, rowSpacing: f.rowSpacing } : {}),
  });
}

function buildItemFromFields(f: EntityFields): RawDxfItem | null {
  const layer = f.layer || undefined;
  const withLayer = <T extends object>(base: T) => (layer ? { ...base, layer } : base);
  switch (f.kind) {
    case "LINE":
      return withLayer({ kind: "line" as const, x1: f.x1, y1: f.y1, x2: f.x2, y2: f.y2 });
    case "CIRCLE":
      return withLayer({
        kind: "circle" as const,
        cx: f.x1,
        cy: f.y1,
        r: Math.max(0.1, f.hasR ? f.r : 1),
      });
    case "ARC":
      return withLayer({
        kind: "arc" as const,
        cx: f.x1,
        cy: f.y1,
        r: Math.max(0.1, f.hasR ? f.r : 1),
        startDeg: f.startDeg,
        endDeg: f.hasEndDeg ? f.endDeg : 360,
      });
    case "LWPOLYLINE": {
      const closed = (f.flags & 1) === 1;
      return withLayer({
        kind: "lwpolyline" as const,
        points: expandPolylineBulges(f.verts, f.bulges, closed),
        closed,
      });
    }
    case "TEXT":
      return withLayer({
        kind: "text" as const,
        x: f.x1,
        y: f.y1,
        height: f.hasR ? f.r : 12,
        text: f.text,
      });
    case "MTEXT":
      return withLayer({
        kind: "text" as const,
        x: f.x1,
        y: f.y1,
        height: f.hasR ? f.r : 12,
        text: cleanMtext(f.textChunks.join("")),
      });
    case "INSERT":
      return buildInsertFromFields(f, withLayer);
    default:
      return null;
  }
}

function readEntityFields(cursor: DxfCursor, f: EntityFields): void {
  resetEntityFields(f, cursor.value.trim().toUpperCase());
  while (nextDxfPair(cursor)) {
    if (cursor.code === 0) {
      cursor.hasPeek = true;
      break;
    }
    applyFieldCode(f, cursor.code, cursor.value);
  }
}

function readPolylineSequence(cursor: DxfCursor, header: EntityFields): DxfEntity {
  const layer = header.layer || undefined;
  const closed = (header.flags & 1) === 1;
  const vertices: DxfPoint[] = [];
  const bulges: number[] = [];
  const vf = createEntityFields();
  while (nextDxfPair(cursor)) {
    if (cursor.code !== 0) continue;
    readEntityFields(cursor, vf);
    if (vf.kind === "SEQEND") break;
    if (vf.kind === "VERTEX") {
      vertices.push({ x: vf.x1, y: vf.y1 });
      bulges.push(vf.bulge);
    }
  }
  const base = {
    kind: "lwpolyline" as const,
    points: expandPolylineBulges(vertices, bulges, closed),
    closed,
  };
  return layer ? { ...base, layer } : base;
}

interface DxfScanState {
  blocks: Map<string, DxfBlockDef>;
  modelItems: RawDxfItem[];
  unsupported: Record<string, number>;
  section: "NONE" | "BLOCKS" | "ENTITIES" | "OTHER";
  currentBlock: DxfBlockDef | null;
}

function handleControlTag(state: DxfScanState, f: EntityFields): boolean {
  if (f.kind === "SECTION") {
    const name = f.name.toUpperCase();
    state.section =
      name === "BLOCKS" ? "BLOCKS" : name === "ENTITIES" || name === "" ? "ENTITIES" : "OTHER";
    return true;
  }
  if (f.kind === "ENDSEC" || f.kind === "EOF") {
    state.section = "NONE";
    state.currentBlock = null;
    return true;
  }
  if (state.section === "BLOCKS" && f.kind === "BLOCK") {
    state.currentBlock = { name: f.name, baseX: f.x1, baseY: f.y1, items: [] };
    return true;
  }
  if (state.section === "BLOCKS" && f.kind === "ENDBLK") {
    if (state.currentBlock?.name) state.blocks.set(state.currentBlock.name, state.currentBlock);
    state.currentBlock = null;
    return true;
  }
  return false;
}

function buildDxfWarnings(unsupported: Record<string, number>, extWarnings: number): string[] {
  const warnings = Object.entries(unsupported).map(
    ([type, count]) => `Unsupported DXF entity omitted: ${type} (${count}).`,
  );
  if (extWarnings > 0) {
    warnings.push(
      `Non-default 3D DXF extrusion direction ignored on ${extWarnings} entit${extWarnings === 1 ? "y" : "ies"}.`,
    );
  }
  return warnings;
}

function recordParsedEntity(state: DxfScanState, target: RawDxfItem[], f: EntityFields): void {
  const item = buildItemFromFields(f);
  if (item) target.push(item);
  else if (f.kind && !STRUCTURAL_TAGS.has(f.kind)) {
    state.unsupported[f.kind] = (state.unsupported[f.kind] ?? 0) + 1;
  }
}

function isNonDefaultExtrusion(f: EntityFields): boolean {
  return Math.abs(f.ex) > 1e-4 || Math.abs(f.ey) > 1e-4 || Math.abs(f.ez - 1) > 1e-4;
}

/** Single-pass streaming ASCII DXF parser with zero intermediate pair/Map allocations (#411). */
export function parseDxfDocument(dxfText: string): ParsedDxfDocument {
  const cursor: DxfCursor = {
    text: dxfText,
    pos: 0,
    len: dxfText.length,
    code: 0,
    value: "",
    hasPeek: false,
  };
  const f = createEntityFields();
  const state: DxfScanState = {
    blocks: new Map(),
    modelItems: [],
    unsupported: {},
    section: "NONE",
    currentBlock: null,
  };
  let extrusionWarnings = 0;

  while (nextDxfPair(cursor)) {
    if (cursor.code !== 0) continue;
    readEntityFields(cursor, f);
    if (handleControlTag(state, f) || state.section === "OTHER") continue;
    const target = state.section === "BLOCKS" ? state.currentBlock?.items : state.modelItems;
    if (!target) continue;
    if (isNonDefaultExtrusion(f)) extrusionWarnings += 1;
    if (f.kind === "POLYLINE") target.push(readPolylineSequence(cursor, f));
    else recordParsedEntity(state, target, f);
  }

  const entities: DxfEntity[] = [];
  const warnings = buildDxfWarnings(state.unsupported, extrusionWarnings);
  expandInsertItems(state.modelItems, state.blocks, entities, warnings);
  return { entities, unsupportedEntities: state.unsupported, warnings };
}

/** Parses ASCII DXF 2D entities with `BLOCKS`/`INSERT` expansion and layers. */
export function parseDxfEntities(dxfText: string): DxfEntity[] {
  return parseDxfDocument(dxfText).entities;
}
