import { expandInsertItems } from "./dxf-transform.js";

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

function readLwPolylinePoints(pairs: Array<[number, string]>, start: number, end: number) {
  const points: DxfPoint[] = [];
  let pendingX: number | null = null;
  for (let i = start; i < end; i++) {
    const code = pairs[i]?.[0];
    const val = Number.parseFloat(pairs[i]?.[1] ?? "");
    if (!Number.isFinite(val)) continue;
    if (code === 10) pendingX = val;
    else if (code === 20 && pendingX !== null) {
      points.push({ x: pendingX, y: val });
      pendingX = null;
    }
  }
  return points;
}

function readEntityMap(
  pairs: Array<[number, string]>,
  startIdx: number,
): { kind: string; values: Map<number, string>; textChunks: string[]; endIdx: number } {
  const kind = (pairs[startIdx]?.[1] ?? "").trim().toUpperCase();
  const values = new Map<number, string>();
  const textChunks: string[] = [];
  let idx = startIdx + 1;
  while (idx < pairs.length && pairs[idx]?.[0] !== 0) {
    const code = pairs[idx]?.[0];
    const val = pairs[idx]?.[1];
    if (code !== undefined && val !== undefined) {
      if (code === 3 || code === 1) textChunks.push(val);
      if (!values.has(code)) values.set(code, val.trim());
    }
    idx += 1;
  }
  return { kind, values, textChunks, endIdx: idx };
}

function cleanMtext(raw: string): string {
  return raw
    .replace(/\\P/gi, " ")
    .replace(/\\[A-Za-z][^;]*;/g, "")
    .replace(/[{}]/g, "")
    .replace(/%%d/gi, "°")
    .replace(/%%c/gi, "Ø")
    .replace(/%%p/gi, "±")
    .trim();
}

function mapNum(values: Map<number, string>, code: number, fallback = 0): number {
  const parsed = Number.parseFloat(values.get(code) ?? "");
  return Number.isFinite(parsed) ? parsed : fallback;
}

function buildDxfItem(
  kind: string,
  values: Map<number, string>,
  textChunks: string[],
  pairs: Array<[number, string]>,
  startIdx: number,
  endIdx: number,
): RawDxfItem | null {
  const layer = values.get(8)?.trim() || undefined;
  const withLayer = <T extends object>(base: T) => (layer ? { ...base, layer } : base);
  if (kind === "LINE")
    return withLayer({
      kind: "line" as const,
      x1: mapNum(values, 10),
      y1: mapNum(values, 20),
      x2: mapNum(values, 11),
      y2: mapNum(values, 21),
    });
  if (kind === "CIRCLE")
    return withLayer({
      kind: "circle" as const,
      cx: mapNum(values, 10),
      cy: mapNum(values, 20),
      r: Math.max(0.1, mapNum(values, 40, 1)),
    });
  if (kind === "ARC")
    return withLayer({
      kind: "arc" as const,
      cx: mapNum(values, 10),
      cy: mapNum(values, 20),
      r: Math.max(0.1, mapNum(values, 40, 1)),
      startDeg: mapNum(values, 50),
      endDeg: mapNum(values, 51, 360),
    });
  if (kind === "LWPOLYLINE")
    return withLayer({
      kind: "lwpolyline" as const,
      points: readLwPolylinePoints(pairs, startIdx + 1, endIdx),
      closed: (Number.parseInt(values.get(70) ?? "0", 10) & 1) === 1,
    });
  if (kind === "TEXT")
    return withLayer({
      kind: "text" as const,
      x: mapNum(values, 10),
      y: mapNum(values, 20),
      height: mapNum(values, 40, 12),
      text: values.get(1) ?? "",
    });
  if (kind === "MTEXT")
    return withLayer({
      kind: "text" as const,
      x: mapNum(values, 10),
      y: mapNum(values, 20),
      height: mapNum(values, 40, 12),
      text: cleanMtext(textChunks.join("")),
    });
  if (kind === "INSERT") {
    const blockName = values.get(2) ?? "";
    return blockName
      ? withLayer({
          kind: "insert" as const,
          blockName,
          x: mapNum(values, 10),
          y: mapNum(values, 20),
          scaleX: mapNum(values, 41, 1),
          scaleY: mapNum(values, 42, 1),
          rotationDeg: mapNum(values, 50),
        })
      : null;
  }
  return null;
}

function readPolylineSequence(
  pairs: Array<[number, string]>,
  startIdx: number,
  values: Map<number, string>,
): { entity: DxfEntity; nextIdx: number } {
  const layer = values.get(8)?.trim() || undefined;
  const closed = (Number.parseInt(values.get(70) ?? "0", 10) & 1) === 1;
  const points: DxfPoint[] = [];
  let cursor = startIdx;
  while (cursor < pairs.length) {
    if (pairs[cursor]?.[0] !== 0) {
      cursor += 1;
      continue;
    }
    const { kind, values: vMap, endIdx } = readEntityMap(pairs, cursor);
    cursor = endIdx;
    if (kind === "SEQEND") break;
    if (kind === "VERTEX") {
      points.push({ x: mapNum(vMap, 10), y: mapNum(vMap, 20) });
    }
  }
  const base = { kind: "lwpolyline" as const, points, closed };
  return { entity: layer ? { ...base, layer } : base, nextIdx: cursor };
}

function parseDxfPairs(dxfText: string): Array<[number, string]> {
  const lines = dxfText.split(/\r?\n/);
  const pairs: Array<[number, string]> = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number.parseInt((lines[i] ?? "").trim(), 10);
    if (Number.isFinite(code)) {
      pairs.push([code, lines[i + 1] ?? ""]);
    }
  }
  return pairs;
}

function recordUnsupported(counts: Record<string, number>, kind: string): void {
  if (!kind || STRUCTURAL_TAGS.has(kind)) return;
  counts[kind] = (counts[kind] ?? 0) + 1;
}

interface DxfScanState {
  blocks: Map<string, DxfBlockDef>;
  modelItems: RawDxfItem[];
  unsupported: Record<string, number>;
  section: "NONE" | "BLOCKS" | "ENTITIES" | "OTHER";
  currentBlock: DxfBlockDef | null;
}

function handleDxfControlTag(state: DxfScanState, kind: string, values: Map<number, string>) {
  if (kind === "SECTION") {
    const name = (values.get(2) ?? "").toUpperCase();
    state.section =
      name === "BLOCKS" ? "BLOCKS" : name === "ENTITIES" || name === "" ? "ENTITIES" : "OTHER";
    return true;
  }
  if (kind === "ENDSEC" || kind === "EOF") {
    state.section = "NONE";
    state.currentBlock = null;
    return true;
  }
  if (state.section === "BLOCKS" && kind === "BLOCK") {
    state.currentBlock = {
      name: values.get(2) ?? "",
      baseX: mapNum(values, 10),
      baseY: mapNum(values, 20),
      items: [],
    };
    return true;
  }
  if (state.section === "BLOCKS" && kind === "ENDBLK") {
    if (state.currentBlock?.name) state.blocks.set(state.currentBlock.name, state.currentBlock);
    state.currentBlock = null;
    return true;
  }
  return false;
}

/** Parses ASCII DXF with `BLOCKS`/`ENTITIES` separation, `INSERT` transforms, `POLYLINE`, `MTEXT`. */
export function parseDxfDocument(dxfText: string): ParsedDxfDocument {
  const pairs = parseDxfPairs(dxfText);
  const state: DxfScanState = {
    blocks: new Map(),
    modelItems: [],
    unsupported: {},
    section: "NONE",
    currentBlock: null,
  };
  let cursor = 0;
  while (cursor < pairs.length) {
    if (pairs[cursor]?.[0] !== 0) {
      cursor += 1;
      continue;
    }
    const startIdx = cursor;
    const { kind, values, textChunks, endIdx } = readEntityMap(pairs, startIdx);
    cursor = endIdx;
    if (handleDxfControlTag(state, kind, values) || state.section === "OTHER") continue;
    const target = state.section === "BLOCKS" ? state.currentBlock?.items : state.modelItems;
    if (!target) continue;
    if (kind === "POLYLINE") {
      const poly = readPolylineSequence(pairs, cursor, values);
      cursor = poly.nextIdx;
      target.push(poly.entity);
      continue;
    }
    const item = buildDxfItem(kind, values, textChunks, pairs, startIdx, endIdx);
    if (item) target.push(item);
    else recordUnsupported(state.unsupported, kind);
  }
  const entities: DxfEntity[] = [];
  expandInsertItems(state.modelItems, state.blocks, 0, 0, null, entities, new Set(), 0);
  const warnings = Object.entries(state.unsupported).map(
    ([type, count]) => `Unsupported DXF entity omitted: ${type} (${count}).`,
  );
  return { entities, unsupportedEntities: state.unsupported, warnings };
}

/** Parses ASCII DXF 2D entities with `BLOCKS`/`INSERT` expansion and layers. */
export function parseDxfEntities(dxfText: string): DxfEntity[] {
  return parseDxfDocument(dxfText).entities;
}
