import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  PageTextContent,
  RenderOptions,
} from "../types.js";

const UTF8_DEC = new TextDecoder("utf-8");

export {
  type DwgInspectionResult,
  DwgPreviewDocumentAdapter,
  inspectDwgFile,
} from "./dwg-format.js";

export interface IfcEntity {
  id: number;
  type: string;
  name: string;
  rawArgs: string;
  point?: readonly [number, number];
}

export interface IfcRelation {
  type: string;
  parentId: number;
  childIds: number[];
}

export interface IfcProperty {
  name: string;
  value: string;
}

export interface IfcDocument {
  schema: string;
  description: string;
  fileName: string;
  entities: IfcEntity[];
  relations: IfcRelation[];
  properties: IfcProperty[];
}

const BIM_TYPES = new Set([
  "IFCPROJECT",
  "IFCSITE",
  "IFCBUILDING",
  "IFCBUILDINGSTOREY",
  "IFCWALL",
  "IFCWALLSTANDARDCASE",
  "IFCSLAB",
  "IFCCOLUMN",
  "IFCDOOR",
  "IFCWINDOW",
  "IFCSPACE",
]);

function extractHeaderValue(text: string, key: string): string {
  const raw = new RegExp(`${key}\\s*\\(([^;]+)\\)`, "i").exec(text)?.[1] ?? "";
  return /'([^']*)'/.exec(raw)?.[1] ?? raw.trim();
}

function parseStepRefs(arg: string): number[] {
  return [...arg.matchAll(/#(\d+)/g)].map((m) => Number.parseInt(m[1] ?? "0", 10));
}

function parseCartesianPoint(rawArgs: string): readonly [number, number] | undefined {
  const inner = /\(([-\d.eE+\s,]+)\)/.exec(rawArgs)?.[1];
  if (!inner) return undefined;
  const nums = inner.split(",").map((s) => Number.parseFloat(s.trim()));
  return nums.length >= 2 && Number.isFinite(nums[0]) && Number.isFinite(nums[1])
    ? [nums[0] ?? 0, nums[1] ?? 0]
    : undefined;
}

function readEntityName(rawArgs: string): string {
  const strings = [...rawArgs.matchAll(/'([^']*)'/g)].map((m) => m[1] ?? "");
  return strings[1] ?? strings[0] ?? "";
}

function parseRelationArgs(type: string, rawArgs: string): IfcRelation | null {
  const listMatch = /\((#[0-9,\s#]+)\)\s*,\s*#(\d+)/.exec(rawArgs);
  if (listMatch?.[1] && listMatch[2]) {
    return {
      type,
      childIds: parseStepRefs(listMatch[1]),
      parentId: Number.parseInt(listMatch[2], 10),
    };
  }
  const aggMatch = /#(\d+)\s*,\s*\((#[0-9,\s#]+)\)/.exec(rawArgs);
  if (aggMatch?.[1] && aggMatch[2]) {
    return {
      type,
      parentId: Number.parseInt(aggMatch[1], 10),
      childIds: parseStepRefs(aggMatch[2]),
    };
  }
  return null;
}

function ingestIfcLine(
  id: number,
  type: string,
  rawArgs: string,
  doc: IfcDocument,
  points: Map<number, readonly [number, number]>,
): void {
  if (type === "IFCCARTESIANPOINT") {
    const pt = parseCartesianPoint(rawArgs);
    if (pt) points.set(id, pt);
  } else if (type === "IFCPROPERTYSINGLEVALUE") {
    const name = /'([^']*)'/.exec(rawArgs)?.[1] ?? `prop_${id}`;
    const value = (/IFC[A-Z]+\(([^)]+)\)/.exec(rawArgs)?.[1] ?? "").replaceAll("'", "").trim();
    doc.properties.push({ name, value });
  } else if (type === "IFCRELAGGREGATES" || type === "IFCRELCONTAINEDINSPATIALSTRUCTURE") {
    const rel = parseRelationArgs(type, rawArgs);
    if (rel) doc.relations.push(rel);
  } else if (BIM_TYPES.has(type)) {
    doc.entities.push({ id, type, name: readEntityName(rawArgs) || `${type}#${id}`, rawArgs });
  }
}

/** Parses an IFC STEP (`ISO-10303-21`) text document into BIM entities, relations, and properties. */
export function parseIfcStepDocument(text: string): IfcDocument {
  const doc: IfcDocument = {
    schema: extractHeaderValue(text, "FILE_SCHEMA"),
    description: extractHeaderValue(text, "FILE_DESCRIPTION"),
    fileName: extractHeaderValue(text, "FILE_NAME"),
    entities: [],
    relations: [],
    properties: [],
  };
  const points = new Map<number, readonly [number, number]>();
  const lineRe = /^\s*#(\d+)\s*=\s*([A-Z0-9_]+)\s*\((.*)\)\s*;\s*$/gm;
  let match = lineRe.exec(text);
  while (match !== null) {
    ingestIfcLine(
      Number.parseInt(match[1] ?? "0", 10),
      (match[2] ?? "").toUpperCase(),
      match[3] ?? "",
      doc,
      points,
    );
    match = lineRe.exec(text);
  }
  for (const ent of doc.entities) {
    const hit = parseStepRefs(ent.rawArgs)
      .map((r) => points.get(r))
      .find((p) => p !== undefined);
    if (hit) ent.point = hit;
  }
  return doc;
}

function entityColor(type: string): string {
  if (type.includes("WALL")) return "#38bdf8";
  if (type.includes("COLUMN")) return "#f59e0b";
  if (type.includes("SLAB")) return "#64748b";
  if (type.includes("DOOR")) return "#4ade80";
  if (type.includes("WINDOW")) return "#a78bfa";
  return "#94a3b8";
}

function drawGrid(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.fillStyle = "#0f172a";
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "rgba(148,163,184,0.14)";
  ctx.lineWidth = 1;
  for (let x = 0; x <= w; x += 40) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let y = 0; y <= h; y += 40) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }
}

function drawIfcFloorplan(
  ctx: CanvasRenderingContext2D,
  doc: IfcDocument,
  w: number,
  h: number,
): void {
  drawGrid(ctx, w, h);
  const placed = doc.entities.filter((e) => e.point !== undefined);
  const xs = placed.map((e) => e.point?.[0] ?? 0);
  const ys = placed.map((e) => e.point?.[1] ?? 0);
  const minX = xs.length ? Math.min(...xs) : 0;
  const minY = ys.length ? Math.min(...ys) : 0;
  const spanX = Math.max(1, (xs.length ? Math.max(...xs) : 10) - minX);
  const spanY = Math.max(1, (ys.length ? Math.max(...ys) : 10) - minY);
  const mapX = (x: number): number => 80 + ((x - minX) / spanX) * (w - 160);
  const mapY = (y: number): number => h - 80 - ((y - minY) / spanY) * (h - 160);

  (placed.length > 0 ? placed : doc.entities.slice(0, 12)).forEach((ent, i) => {
    const px = ent.point ? mapX(ent.point[0]) : 100 + (i % 4) * 120;
    const py = ent.point ? mapY(ent.point[1]) : 120 + Math.floor(i / 4) * 90;
    ctx.fillStyle = entityColor(ent.type);
    ctx.strokeStyle = "#e2e8f0";
    ctx.lineWidth = 1.5;
    if (ent.type.includes("COLUMN")) {
      ctx.beginPath();
      ctx.arc(px, py, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else {
      const rw = ent.type.includes("WALL") ? 56 : 36;
      const rh = ent.type.includes("WALL") ? 16 : 24;
      ctx.fillRect(px - rw / 2, py - rh / 2, rw, rh);
      ctx.strokeRect(px - rw / 2, py - rh / 2, rw, rh);
    }
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "11px system-ui, sans-serif";
    ctx.fillText(ent.name, px - 24, py - 16);
  });

  ctx.fillStyle = "#cbd5e1";
  ctx.font = "bold 12px monospace";
  ctx.fillText(`${doc.schema || "IFC"} · ${doc.entities.length} BIM entities`, 20, 26);
  ctx.strokeStyle = "#38bdf8";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(20, h - 22);
  ctx.lineTo(120, h - 22);
  ctx.stroke();
  ctx.fillStyle = "#38bdf8";
  ctx.font = "11px monospace";
  ctx.fillText("10 m scale", 20, h - 28);
}

const VIEW_W = 640;
const VIEW_H = 440;

/** Zero-dependency IFC BIM STEP viewer adapter rendering 2D schematic floorplans (#768). */
export class IfcBimDocumentAdapter implements DocumentAdapter {
  readonly id = "ifc-bim";
  private doc: IfcDocument | null = null;

  canHandle(mimeType: string, fileName: string): boolean {
    const m = mimeType.toLowerCase();
    const f = fileName.toLowerCase();
    return f.endsWith(".ifc") || m === "application/x-step" || m === "model/ifc";
  }

  getDocument(): IfcDocument | null {
    return this.doc;
  }

  async load(source: LoadedDocumentSource, _options: EngineOptions): Promise<DocumentInfo> {
    this.doc = parseIfcStepDocument(UTF8_DEC.decode(source.bytes));
    return {
      title: source.fileName || this.doc.fileName || "IFC Model",
      mimeType: source.mimeType || "model/ifc",
      pageCount: 1,
      pages: [{ pageIndex: 0, width: VIEW_W, height: VIEW_H, rotation: 0 }],
      outline: [],
    };
  }

  async renderPage(
    _pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ): Promise<void> {
    if (!this.doc) return;
    const dpr = options.devicePixelRatio ?? 1;
    canvas.width = Math.max(1, Math.round(VIEW_W * options.scale * dpr));
    canvas.height = Math.max(1, Math.round(VIEW_H * options.scale * dpr));
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.save();
    ctx.scale(options.scale * dpr, options.scale * dpr);
    drawIfcFloorplan(ctx, this.doc, VIEW_W, VIEW_H);
    ctx.restore();
  }

  async getTextContent(pageIndex: number): Promise<PageTextContent> {
    const lines = [
      ...(this.doc?.entities.map((e) => `#${e.id} ${e.type} ${e.name}`) ?? []),
      ...(this.doc?.properties.map((p) => `${p.name}: ${p.value}`) ?? []),
    ];
    return {
      pageIndex,
      pageWidth: VIEW_W,
      pageHeight: VIEW_H,
      fullText: lines.join("\n"),
      spans: [],
    };
  }

  dispose(): void {
    this.doc = null;
  }
}
