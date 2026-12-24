import { VellumError } from "../errors.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  RenderOptions,
} from "../types.js";

export type DxfEntity =
  | { kind: "line"; x1: number; y1: number; x2: number; y2: number }
  | { kind: "circle"; cx: number; cy: number; r: number }
  | { kind: "arc"; cx: number; cy: number; r: number; startDeg: number; endDeg: number }
  | { kind: "text"; x: number; y: number; height: number; text: string };

export interface DicomImageData {
  rows: number;
  columns: number;
  bitsAllocated: number;
  windowCenter: number;
  windowWidth: number;
  rgba: Uint8ClampedArray;
}

const DXF_W = 800;
const DXF_H = 600;
const asciiDecoder = new TextDecoder("ascii");

function readDxfEntity(
  pairs: Array<[number, string]>,
  startIdx: number,
): [DxfEntity | null, number] {
  const kind = pairs[startIdx]?.[1].trim().toUpperCase();
  const values = new Map<number, string>();
  let idx = startIdx + 1;
  while (idx < pairs.length && pairs[idx]?.[0] !== 0) {
    const code = pairs[idx]?.[0];
    const val = pairs[idx]?.[1];
    if (code !== undefined && val !== undefined && !values.has(code)) {
      values.set(code, val.trim());
    }
    idx += 1;
  }
  const num = (code: number, fallback = 0): number => {
    const parsed = Number.parseFloat(values.get(code) ?? "");
    return Number.isFinite(parsed) ? parsed : fallback;
  };
  if (kind === "LINE") {
    return [{ kind: "line", x1: num(10), y1: num(20), x2: num(11), y2: num(21) }, idx];
  }
  if (kind === "CIRCLE") {
    return [{ kind: "circle", cx: num(10), cy: num(20), r: Math.max(0.1, num(40, 1)) }, idx];
  }
  if (kind === "ARC") {
    return [
      {
        kind: "arc",
        cx: num(10),
        cy: num(20),
        r: Math.max(0.1, num(40, 1)),
        startDeg: num(50, 0),
        endDeg: num(51, 360),
      },
      idx,
    ];
  }
  if (kind === "TEXT") {
    return [
      { kind: "text", x: num(10), y: num(20), height: num(40, 12), text: values.get(1) ?? "" },
      idx,
    ];
  }
  return [null, idx];
}

/** Parses ASCII DXF 2D entities (`LINE`, `CIRCLE`, `ARC`, `TEXT`). */
export function parseDxfEntities(dxfText: string): DxfEntity[] {
  const lines = dxfText.split(/\r?\n/);
  const pairs: Array<[number, string]> = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number.parseInt((lines[i] ?? "").trim(), 10);
    if (Number.isFinite(code)) {
      pairs.push([code, lines[i + 1] ?? ""]);
    }
  }
  const entities: DxfEntity[] = [];
  let cursor = 0;
  while (cursor < pairs.length) {
    if (pairs[cursor]?.[0] === 0) {
      const [entity, next] = readDxfEntity(pairs, cursor);
      if (entity) entities.push(entity);
      cursor = next;
    } else {
      cursor += 1;
    }
  }
  return entities;
}

function computeDxfBounds(entities: DxfEntity[]): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const expand = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };
  for (const e of entities) {
    if (e.kind === "line") {
      expand(e.x1, e.y1);
      expand(e.x2, e.y2);
    } else if (e.kind === "circle" || e.kind === "arc") {
      expand(e.cx - e.r, e.cy - e.r);
      expand(e.cx + e.r, e.cy + e.r);
    } else {
      expand(e.x, e.y);
    }
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 100, maxY: 100 };
  return { minX, minY, maxX, maxY };
}

function drawDxfEntity(
  ctx: CanvasRenderingContext2D,
  e: DxfEntity,
  mapX: (x: number) => number,
  mapY: (y: number) => number,
  fitScale: number,
): void {
  ctx.beginPath();
  if (e.kind === "line") {
    ctx.moveTo(mapX(e.x1), mapY(e.y1));
    ctx.lineTo(mapX(e.x2), mapY(e.y2));
    ctx.stroke();
  } else if (e.kind === "circle") {
    ctx.arc(mapX(e.cx), mapY(e.cy), e.r * fitScale, 0, Math.PI * 2);
    ctx.stroke();
  } else if (e.kind === "arc") {
    ctx.arc(
      mapX(e.cx),
      mapY(e.cy),
      e.r * fitScale,
      (-e.startDeg * Math.PI) / 180,
      (-e.endDeg * Math.PI) / 180,
      true,
    );
    ctx.stroke();
  } else {
    ctx.font = `${Math.max(9, Math.round(e.height * fitScale))}px system-ui, sans-serif`;
    ctx.fillStyle = "#0f172a";
    ctx.fillText(e.text, mapX(e.x), mapY(e.y));
  }
}

export class DxfCadDocumentAdapter implements DocumentAdapter {
  readonly id = "dxf-cad";
  private entities: DxfEntity[] = [];

  canHandle(mimeType: string, fileName: string): boolean {
    const lowerMime = mimeType.toLowerCase();
    const lowerName = fileName.toLowerCase();
    return lowerMime.includes("dxf") || lowerName.endsWith(".dxf");
  }

  async load(source: LoadedDocumentSource, _options: EngineOptions): Promise<DocumentInfo> {
    this.entities = parseDxfEntities(new TextDecoder("utf-8").decode(source.bytes));
    return {
      title: source.fileName || "CAD Drawing",
      mimeType: source.mimeType || "image/vnd.dxf",
      pageCount: 1,
      pages: [{ pageIndex: 0, width: DXF_W, height: DXF_H, rotation: 0 }],
      outline: [],
    };
  }

  async renderPage(
    _pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ): Promise<void> {
    const dpr =
      options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
    const cssW = Math.max(1, Math.round(DXF_W * options.scale));
    const cssH = Math.max(1, Math.round(DXF_H * options.scale));
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    canvas.width = Math.max(1, Math.round(cssW * dpr));
    canvas.height = Math.max(1, Math.round(cssH * dpr));
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const bounds = computeDxfBounds(this.entities);
    const pad = 40;
    const spanX = Math.max(1, bounds.maxX - bounds.minX);
    const spanY = Math.max(1, bounds.maxY - bounds.minY);
    const fitScale = Math.min((DXF_W - pad * 2) / spanX, (DXF_H - pad * 2) / spanY);
    const mapX = (x: number) => pad + (x - bounds.minX) * fitScale;
    const mapY = (y: number) => DXF_H - pad - (y - bounds.minY) * fitScale;

    ctx.save();
    ctx.scale(options.scale * dpr, options.scale * dpr);
    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(0, 0, DXF_W, DXF_H);
    ctx.strokeStyle = "#1d4ed8";
    ctx.lineWidth = 1.5;
    for (const entity of this.entities) {
      drawDxfEntity(ctx, entity, mapX, mapY, fitScale);
    }
    ctx.restore();
  }

  dispose(): void {
    this.entities = [];
  }
}

export function isDicomPart10Magic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 132 &&
    bytes[128] === 0x44 &&
    bytes[129] === 0x49 &&
    bytes[130] === 0x43 &&
    bytes[131] === 0x4d
  );
}

const LONG_VR_SET = new Set(["OB", "OD", "OF", "OL", "OW", "SQ", "UC", "UN", "UR", "UT"]);

function parseDicomTagLength(
  view: DataView,
  bytes: Uint8Array,
  cursor: number,
): { vr: string; length: number; dataStart: number } {
  const vr = asciiDecoder.decode(bytes.subarray(cursor + 4, cursor + 6));
  if (LONG_VR_SET.has(vr)) {
    return { vr, length: view.getUint32(cursor + 8, true), dataStart: cursor + 12 };
  }
  return { vr, length: view.getUint16(cursor + 6, true), dataStart: cursor + 8 };
}

function parseDicomWindowValue(raw: Uint8Array, fallback: number): number {
  const first = asciiDecoder.decode(raw).trim().split("\\")[0] ?? "";
  const parsed = Number.parseFloat(first);
  return Number.isFinite(parsed) && parsed !== 0 ? parsed : fallback;
}

interface DicomState {
  rows: number;
  columns: number;
  bitsAllocated: number;
  windowCenter: number;
  windowWidth: number;
  pixelData: Uint8Array;
}

function applyDicomTag(
  s: DicomState,
  v: DataView,
  tag: number,
  ds: number,
  len: number,
  sl: Uint8Array,
): boolean {
  if (tag === 0x00280010 && len >= 2) s.rows = v.getUint16(ds, true);
  else if (tag === 0x00280011 && len >= 2) s.columns = v.getUint16(ds, true);
  else if (tag === 0x00280100 && len >= 2) s.bitsAllocated = v.getUint16(ds, true);
  else if (tag === 0x00281050) s.windowCenter = parseDicomWindowValue(sl, s.windowCenter);
  else if (tag === 0x00281051)
    s.windowWidth = Math.max(1, parseDicomWindowValue(sl, s.windowWidth));
  else if (tag === 0x7fe00010) {
    s.pixelData = sl;
    return true;
  }
  return false;
}

function decodeDicomRgba(s: DicomState): Uint8ClampedArray {
  const count = s.rows * s.columns;
  const rgba = new Uint8ClampedArray(count * 4);
  const low = s.windowCenter - s.windowWidth / 2;
  const pv = new DataView(s.pixelData.buffer, s.pixelData.byteOffset, s.pixelData.byteLength);
  for (let i = 0; i < count; i++) {
    const sample =
      s.bitsAllocated === 16 && i * 2 + 1 < s.pixelData.length
        ? pv.getUint16(i * 2, true)
        : (s.pixelData[i] ?? 0);
    const norm = Math.max(0, Math.min(255, Math.round(((sample - low) / s.windowWidth) * 255)));
    rgba[i * 4] = norm;
    rgba[i * 4 + 1] = norm;
    rgba[i * 4 + 2] = norm;
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

/** Parses DICOM Part 10 Explicit VR Little Endian tags and renders 8/16-bit grayscale pixels. */
export function parseDicomPart10(bytes: Uint8Array): DicomImageData {
  if (!isDicomPart10Magic(bytes)) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid DICOM Part 10 magic header (DICM).");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const s: DicomState = {
    rows: 1,
    columns: 1,
    bitsAllocated: 8,
    windowCenter: 128,
    windowWidth: 256,
    pixelData: new Uint8Array(0),
  };
  let cursor = 132;
  while (cursor + 8 <= bytes.length) {
    const tag = (view.getUint16(cursor, true) << 16) | view.getUint16(cursor + 2, true);
    const { length, dataStart } = parseDicomTagLength(view, bytes, cursor);
    if (length === 0xffffffff || dataStart + length > bytes.length) break;
    if (
      applyDicomTag(s, view, tag, dataStart, length, bytes.subarray(dataStart, dataStart + length))
    )
      break;
    cursor = dataStart + length;
  }
  return {
    rows: s.rows,
    columns: s.columns,
    bitsAllocated: s.bitsAllocated,
    windowCenter: s.windowCenter,
    windowWidth: s.windowWidth,
    rgba: decodeDicomRgba(s),
  };
}

export class DicomDocumentAdapter implements DocumentAdapter {
  readonly id = "dicom";
  private image: DicomImageData | null = null;

  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
    const lowerMime = mimeType.toLowerCase();
    const lowerName = fileName.toLowerCase();
    return (
      lowerMime === "application/dicom" ||
      lowerName.endsWith(".dcm") ||
      lowerName.endsWith(".dicom") ||
      isDicomPart10Magic(bytes)
    );
  }

  async load(source: LoadedDocumentSource, _options: EngineOptions): Promise<DocumentInfo> {
    this.image = parseDicomPart10(source.bytes);
    return {
      title: source.fileName || "DICOM Study",
      mimeType: source.mimeType || "application/dicom",
      pageCount: 1,
      pages: [{ pageIndex: 0, width: this.image.columns, height: this.image.rows, rotation: 0 }],
      outline: [],
    };
  }

  async renderPage(
    _pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ): Promise<void> {
    if (!this.image) return;
    const { columns: w, rows: h, rgba } = this.image;
    const dpr =
      options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
    const cssW = Math.max(1, Math.round(w * options.scale));
    const cssH = Math.max(1, Math.round(h * options.scale));
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    canvas.width = Math.max(1, Math.round(cssW * dpr));
    canvas.height = Math.max(1, Math.round(cssH * dpr));

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const temp = document.createElement("canvas");
    temp.width = w;
    temp.height = h;
    const tctx = temp.getContext("2d");
    if (!tctx) return;
    const safeRgba = new Uint8ClampedArray(rgba.byteLength);
    safeRgba.set(rgba);
    tctx.putImageData(new ImageData(safeRgba, w, h), 0, 0);
    ctx.drawImage(temp, 0, 0, canvas.width, canvas.height);
  }

  dispose(): void {
    this.image = null;
  }
}
