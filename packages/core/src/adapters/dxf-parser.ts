import { parseDxfEntitiesWithFallback } from "./binary-wasm-helpers.js";
import { readHatchEntity, readLeaderEntity, readSplineEntity } from "./dxf-advanced.js";
import { decodeDxfBytes, expandPolylineBulges } from "./dxf-bulge.js";
import {
  applyDxfNumericCode,
  buildDimensionItems,
  buildEntityFromFields,
  buildEntityMeta,
} from "./dxf-entity-build.js";
import {
  createEntityFields,
  type DxfCursor,
  type EntityFields,
  nextDxfPair,
  pushBoundedTextChunk,
  resetEntityFields,
} from "./dxf-scanner.js";
import { buildDxfWarnings, buildLayerInfo, type DxfLayerInfo } from "./dxf-tables.js";
import { expandInsertItems } from "./dxf-transform.js";

export type { DxfLayerInfo };
export { decodeDxfBytes };

export interface DxfPoint {
  x: number;
  y: number;
}

export type DxfEntity =
  | {
      kind: "line";
      layer?: string;
      colorIndex?: number;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    }
  | { kind: "circle"; layer?: string; colorIndex?: number; cx: number; cy: number; r: number }
  | {
      kind: "arc";
      layer?: string;
      colorIndex?: number;
      cx: number;
      cy: number;
      r: number;
      startDeg: number;
      endDeg: number;
    }
  | {
      kind: "ellipse";
      layer?: string;
      colorIndex?: number;
      cx: number;
      cy: number;
      majorX: number;
      majorY: number;
      ratio: number;
      startParam: number;
      endParam: number;
    }
  | {
      kind: "lwpolyline";
      layer?: string;
      colorIndex?: number;
      points: DxfPoint[];
      closed: boolean;
    }
  | {
      kind: "hatch";
      layer?: string;
      colorIndex?: number;
      loops: DxfPoint[][];
      solid: boolean;
    }
  | {
      kind: "text";
      layer?: string;
      colorIndex?: number;
      x: number;
      y: number;
      x2?: number;
      y2?: number;
      height: number;
      text: string;
      rotationDeg?: number;
      hAlign?: number;
      vAlign?: number;
    };

export interface DxfInsertRef {
  kind: "insert";
  blockName: string;
  layer?: string;
  colorIndex?: number;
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
  layers: Record<string, DxfLayerInfo>;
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
  "TABLE",
  "ENDTAB",
  "LAYER",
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
  if (code === 1 || code === 3) {
    pushBoundedTextChunk(f, raw);
    if (code === 1 && !f.text) f.text = raw.trim();
    return;
  }
  if (code === 2) {
    if (!f.name) f.name = raw.trim();
    return;
  }
  if (code === 8) {
    if (!f.layer) f.layer = raw.trim();
    return;
  }
  if (code === 10 || code === 20) {
    const v = Number.parseFloat(raw);
    if (Number.isFinite(v)) applyCoordPair(f, code, v);
    return;
  }
  applyDxfNumericCode(f, code, Number.parseFloat(raw), Number.parseInt(raw.trim(), 10));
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
  return {
    kind: "lwpolyline" as const,
    points: expandPolylineBulges(vertices, bulges, closed),
    closed,
    ...buildEntityMeta(header),
  };
}

interface PendingDimension {
  target: RawDxfItem[];
  fields: EntityFields;
}

interface DxfScanState {
  blocks: Map<string, DxfBlockDef>;
  layers: Record<string, DxfLayerInfo>;
  modelItems: RawDxfItem[];
  pendingDims: PendingDimension[];
  unsupported: Record<string, number>;
  hatchWarnings: string[];
  extrusionWarnings: number;
  paperSpaceCount: number;
  section: "NONE" | "TABLES" | "BLOCKS" | "ENTITIES" | "OTHER";
  inLayerTable: boolean;
  currentBlock: DxfBlockDef | null;
}

function handleTablesTag(state: DxfScanState, f: EntityFields): boolean {
  if (f.kind === "TABLE") {
    state.inLayerTable = f.name.toUpperCase() === "LAYER";
    return true;
  }
  if (f.kind === "ENDTAB") {
    state.inLayerTable = false;
    return true;
  }
  if (state.inLayerTable && f.kind === "LAYER" && f.name) {
    state.layers[f.name] = buildLayerInfo(f.name, f.hasColor ? f.colorIndex : 7, f.flags);
  }
  return true;
}

function handleBlocksTag(state: DxfScanState, f: EntityFields): boolean {
  if (f.kind === "BLOCK") {
    state.currentBlock = { name: f.name, baseX: f.x1, baseY: f.y1, items: [] };
    return true;
  }
  if (f.kind === "ENDBLK") {
    if (state.currentBlock?.name) {
      state.blocks.set(state.currentBlock.name.toUpperCase(), state.currentBlock);
    }
    state.currentBlock = null;
    return true;
  }
  return false;
}

function resolveSectionName(raw: string): DxfScanState["section"] {
  const name = raw.toUpperCase();
  if (name === "TABLES") return "TABLES";
  if (name === "BLOCKS") return "BLOCKS";
  if (name === "ENTITIES" || name === "") return "ENTITIES";
  return "OTHER";
}

function handleControlTag(state: DxfScanState, f: EntityFields): boolean {
  if (f.kind === "SECTION") {
    state.inLayerTable = false;
    state.section = resolveSectionName(f.name);
    return true;
  }
  if (f.kind === "ENDSEC" || f.kind === "EOF") {
    state.section = "NONE";
    state.inLayerTable = false;
    state.currentBlock = null;
    return true;
  }
  if (state.section === "TABLES") return handleTablesTag(state, f);
  if (state.section === "BLOCKS") return handleBlocksTag(state, f);
  return false;
}

function recordParsedEntity(state: DxfScanState, target: RawDxfItem[], f: EntityFields): void {
  if (f.kind === "DIMENSION") {
    state.pendingDims.push({ target, fields: { ...f, textChunks: [...f.textChunks] } });
    return;
  }
  const item = buildEntityFromFields(f, state.hatchWarnings);
  if (item) target.push(item);
  else if (f.kind && !STRUCTURAL_TAGS.has(f.kind)) {
    state.unsupported[f.kind] = (state.unsupported[f.kind] ?? 0) + 1;
  }
}

function resolvePendingDimensions(state: DxfScanState): void {
  for (const dim of state.pendingDims) {
    const f = dim.fields;
    const withMeta = <T extends object>(base: T) => ({ ...base, ...buildEntityMeta(f) });
    const built = buildDimensionItems(f, state.blocks, withMeta, state.hatchWarnings);
    if (built.length > 0) dim.target.push(...built);
    else state.unsupported.DIMENSION = (state.unsupported.DIMENSION ?? 0) + 1;
  }
}

function isNonDefaultExtrusion(f: EntityFields): boolean {
  return Math.abs(f.ex) > 1e-4 || Math.abs(f.ey) > 1e-4 || Math.abs(f.ez - 1) > 1e-4;
}

const ADVANCED_ENTITY_KINDS = new Set(["SPLINE", "LEADER", "HATCH"]);

function readAdvancedEntity(
  cursor: DxfCursor,
  f: EntityFields,
  kind: string,
  warningsOut: string[],
): DxfEntity[] {
  resetEntityFields(f, kind);
  if (kind === "SPLINE") return readSplineEntity(cursor, f, warningsOut);
  if (kind === "LEADER") return readLeaderEntity(cursor, f);
  return readHatchEntity(cursor, f, warningsOut);
}

function dispatchDxfEntity(
  state: DxfScanState,
  target: RawDxfItem[],
  cursor: DxfCursor,
  f: EntityFields,
): void {
  if (f.kind === "POLYLINE") target.push(readPolylineSequence(cursor, f));
  else recordParsedEntity(state, target, f);
}

function consumeDxfRecord(state: DxfScanState, cursor: DxfCursor, f: EntityFields): void {
  const rawKind = cursor.value.trim().toUpperCase();
  const target = state.section === "BLOCKS" ? state.currentBlock?.items : state.modelItems;
  if (ADVANCED_ENTITY_KINDS.has(rawKind)) {
    const items = readAdvancedEntity(cursor, f, rawKind, state.hatchWarnings);
    if (f.isInvisible) return;
    if (state.section !== "BLOCKS" && f.inPaperSpace) {
      state.paperSpaceCount += items.length > 0 ? 1 : 0;
      return;
    }
    if (target) target.push(...items);
    return;
  }
  readEntityFields(cursor, f);
  if (handleControlTag(state, f) || state.section === "OTHER" || !target || f.isInvisible) return;
  if (state.section !== "BLOCKS" && f.inPaperSpace) {
    state.paperSpaceCount += 1;
    return;
  }
  if (isNonDefaultExtrusion(f)) state.extrusionWarnings += 1;
  dispatchDxfEntity(state, target, cursor, f);
}

/** Single-pass streaming ASCII DXF parser with layer table, ellipse, and dimension support (#411, #675). */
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
    layers: {},
    modelItems: [],
    pendingDims: [],
    unsupported: {},
    hatchWarnings: [],
    extrusionWarnings: 0,
    paperSpaceCount: 0,
    section: "NONE",
    inLayerTable: false,
    currentBlock: null,
  };
  while (nextDxfPair(cursor)) {
    if (cursor.code === 0) consumeDxfRecord(state, cursor, f);
  }
  resolvePendingDimensions(state);
  const entities: DxfEntity[] = [];
  const warnings = [
    ...buildDxfWarnings(state.unsupported, state.extrusionWarnings, state.paperSpaceCount),
    ...state.hatchWarnings,
  ];
  expandInsertItems(state.modelItems, state.blocks, entities, warnings);
  return { entities, layers: state.layers, unsupportedEntities: state.unsupported, warnings };
}

/** Parses ASCII DXF 2D entities with `BLOCKS`/`INSERT` expansion and layers. */
export function parseDxfEntities(dxfText: string): DxfEntity[] {
  return parseDxfEntitiesWithFallback(dxfText, () => parseDxfDocument(dxfText).entities);
}
