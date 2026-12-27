import { expandPolylineBulges } from "./dxf-bulge.js";
import type { DxfBlockDef, RawDxfItem } from "./dxf-parser.js";
import type { EntityFields } from "./dxf-scanner.js";
import { parseTrueColor } from "./dxf-tables.js";
import {
  cleanDxfText,
  cleanMtext,
  MAX_DXF_TEXT_LENGTH,
  resolveMtextAttachment,
} from "./dxf-text.js";

export interface DxfEntityMeta {
  layer?: string;
  colorIndex?: number;
  trueColor?: number;
}

/** Applies common entity metadata codes (layer `8`, invisibility `60`, ACI `62`, paper space `67`, truecolor `420`). */
export function applyDxfCommonMeta(header: EntityFields, code: number, raw: string): boolean {
  if (code === 8 && !header.layer) {
    header.layer = raw.trim();
    return true;
  }
  if (code === 62) {
    const c = Number.parseInt(raw.trim(), 10);
    if (Number.isFinite(c)) {
      header.colorIndex = c;
      header.hasColor = true;
    }
    return true;
  }
  if (code === 420) {
    const tc = parseTrueColor(raw);
    if (tc !== undefined) {
      header.trueColor = tc;
      header.hasTrueColor = true;
    }
    return true;
  }
  if (code === 60) {
    header.isInvisible = Number.parseInt(raw.trim(), 10) !== 0;
    return true;
  }
  if (code === 67) {
    header.inPaperSpace = Number.parseInt(raw.trim(), 10) !== 0;
    return true;
  }
  return false;
}

function resolveTextRotation(f: EntityFields, isMtext: boolean, isTwoPointAlign: boolean): number {
  if (isTwoPointAlign) return (Math.atan2(f.y2 - f.y1, f.x2 - f.x1) * 180) / Math.PI;
  if (isMtext && f.hasPt2 && (Math.abs(f.x2) > 1e-6 || Math.abs(f.y2) > 1e-6)) {
    return (Math.atan2(f.y2, f.x2) * 180) / Math.PI;
  }
  return f.startDeg;
}

function buildTextProps(f: EntityFields, text: string) {
  const isMtext = f.kind === "MTEXT";
  // MTEXT code 71 is attachment point (1..9); code 72 is drawing direction, not alignment (#1492).
  const align = isMtext ? resolveMtextAttachment(f.rows) : { hAlign: f.hAlign, vAlign: f.vAlign };
  const isTwoPointAlign = !isMtext && f.hasPt2 && (align.hAlign === 3 || align.hAlign === 5);
  const hasAlignPt =
    !isMtext && !isTwoPointAlign && f.hasPt2 && (align.hAlign !== 0 || align.vAlign !== 0);
  const rotationDeg = resolveTextRotation(f, isMtext, isTwoPointAlign);
  return {
    kind: "text" as const,
    x: hasAlignPt ? f.x2 : f.x1,
    y: hasAlignPt ? f.y2 : f.y1,
    ...(isTwoPointAlign ? { x2: f.x2, y2: f.y2 } : {}),
    height: f.hasR && f.r > 0 ? f.r : 12,
    text,
    ...(Math.abs(rotationDeg) > 1e-6 ? { rotationDeg } : {}),
    ...(align.hAlign !== 0 ? { hAlign: align.hAlign } : {}),
    ...(align.vAlign !== 0 ? { vAlign: align.vAlign } : {}),
    ...(f.hasColor ? { colorIndex: f.colorIndex } : {}),
    ...(f.hasTrueColor ? { trueColor: f.trueColor } : {}),
  };
}

function buildEllipseFromFields(f: EntityFields, withMeta: <T extends object>(b: T) => T) {
  const majorLen = Math.hypot(f.x2, f.y2);
  if (!(majorLen > 0)) return null;
  const ratio = f.hasR && f.r > 0 ? f.r : 1;
  return withMeta({
    kind: "ellipse" as const,
    cx: f.x1,
    cy: f.y1,
    majorX: f.x2,
    majorY: f.y2,
    ratio,
    startParam: f.hasSx ? f.sx : 0,
    endParam: f.hasSy ? f.sy : Math.PI * 2,
  });
}

function buildInsertFromFields(
  f: EntityFields,
  withMeta: <T extends object>(base: T) => T,
): RawDxfItem | null {
  if (!f.name) return null;
  const colCount = Math.max(1, f.flags || 1);
  const rowCount = Math.max(1, f.rows || 1);
  return withMeta({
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

export function buildDimensionItems(
  f: EntityFields,
  blocks: ReadonlyMap<string, DxfBlockDef>,
  withMeta: <T extends object>(base: T) => T,
  warningsOut?: string[],
): RawDxfItem[] {
  const blockKey = f.name ? f.name.toUpperCase() : "";
  if (f.name && (blocks.has(blockKey) || blocks.has(f.name))) {
    return [
      withMeta({
        kind: "insert" as const,
        blockName: f.name,
        x: 0,
        y: 0,
        scaleX: 1,
        scaleY: 1,
        rotationDeg: 0,
      }),
    ];
  }
  const hasDef = f.hasPt3 && f.hasPt4;
  if (!hasDef) return [];
  const dimType = f.flags & 0x07;
  const p1x = f.x3;
  const p1y = f.y3;
  const p2x = f.x4;
  const p2y = f.y4;
  let ux = 1;
  let uy = 0;
  if (dimType === 0) {
    const theta = (f.startDeg * Math.PI) / 180;
    ux = Math.cos(theta);
    uy = Math.sin(theta);
  } else if (dimType === 1) {
    const len = Math.hypot(p2x - p1x, p2y - p1y);
    if (!(len > 1e-9)) return [];
    ux = (p2x - p1x) / len;
    uy = (p2y - p1y) / len;
  } else {
    // Non-linear dimension without a prebuilt block: emit nothing so parser warns (#1192).
    return [];
  }
  const hasDefPt = Math.abs(f.x1) > 1e-6 || Math.abs(f.y1) > 1e-6;
  const defX = hasDefPt ? f.x1 : p1x;
  const defY = hasDefPt ? f.y1 : p1y;
  const d1 = (p1x - defX) * ux + (p1y - defY) * uy;
  const d2 = (p2x - defX) * ux + (p2y - defY) * uy;
  const q1x = defX + d1 * ux;
  const q1y = defY + d1 * uy;
  const q2x = defX + d2 * ux;
  const q2y = defY + d2 * uy;
  const dist = Math.abs(d2 - d1);
  const items: RawDxfItem[] = [
    withMeta({ kind: "line" as const, x1: p1x, y1: p1y, x2: q1x, y2: q1y }),
    withMeta({ kind: "line" as const, x1: p2x, y1: p2y, x2: q2x, y2: q2y }),
    withMeta({ kind: "line" as const, x1: q1x, y1: q1y, x2: q2x, y2: q2y }),
  ];
  const formatted = dist.toFixed(dist < 10 ? 2 : 1);
  const label = f.text
    ? cleanMtext(f.text.replaceAll("<>", formatted), warningsOut, "DIMENSION")
    : formatted;
  const tx = f.hasPt2 ? f.x2 : (q1x + q2x) / 2;
  const ty = f.hasPt2 ? f.y2 : (q1y + q2y) / 2;
  items.push(
    withMeta({
      kind: "text" as const,
      x: tx,
      y: ty,
      height: Math.max(dist * 0.08, 0.5),
      text: label,
      hAlign: 1,
    }),
  );
  return items;
}

export function buildEntityFromFields(f: EntityFields, warningsOut?: string[]): RawDxfItem | null {
  const meta = buildEntityMeta(f);
  const withMeta = <T extends object>(base: T) => ({ ...base, ...meta });
  switch (f.kind) {
    case "LINE":
      return withMeta({ kind: "line" as const, x1: f.x1, y1: f.y1, x2: f.x2, y2: f.y2 });
    case "CIRCLE": {
      const r = f.hasR ? f.r : 1;
      if (!(r > 0)) return null;
      return withMeta({ kind: "circle" as const, cx: f.x1, cy: f.y1, r });
    }
    case "ARC": {
      const r = f.hasR ? f.r : 1;
      if (!(r > 0)) return null;
      return withMeta({
        kind: "arc" as const,
        cx: f.x1,
        cy: f.y1,
        r,
        startDeg: f.startDeg,
        endDeg: f.hasEndDeg ? f.endDeg : 360,
      });
    }
    case "ELLIPSE":
      return buildEllipseFromFields(f, withMeta);
    case "LWPOLYLINE": {
      const closed = (f.flags & 1) === 1;
      return withMeta({
        kind: "lwpolyline" as const,
        points: expandPolylineBulges(f.verts, f.bulges, closed),
        closed,
      });
    }
    case "TEXT":
      return withMeta(buildTextProps(f, cleanDxfText(f.text, warningsOut, "TEXT")));
    case "MTEXT": {
      const textWarnings = f.textTruncated ? undefined : warningsOut;
      if (f.textTruncated && warningsOut) {
        warningsOut.push(
          `DXF MTEXT text exceeded maximum length (${MAX_DXF_TEXT_LENGTH}) and was truncated.`,
        );
      }
      return withMeta(buildTextProps(f, cleanMtext(f.textChunks.join(""), textWarnings, "MTEXT")));
    }
    case "INSERT":
      return buildInsertFromFields(f, withMeta);
    default:
      return null;
  }
}

function applyDxfIntCode(f: EntityFields, code: number, intVal: number): boolean {
  switch (code) {
    case 60:
      f.isInvisible = intVal !== 0;
      return true;
    case 62:
      f.colorIndex = intVal;
      f.hasColor = true;
      return true;
    case 420:
      if (intVal >= 0 && intVal <= 0x00ff_ffff) {
        f.trueColor = intVal;
        f.hasTrueColor = true;
      }
      return true;
    case 67:
      f.inPaperSpace = intVal !== 0;
      return true;
    case 70:
      f.flags = intVal;
      return true;
    case 71:
      f.rows = intVal;
      return true;
    case 72:
      f.hAlign = intVal;
      return true;
    case 73:
      f.vAlign = intVal;
      return true;
    default:
      return false;
  }
}

export function applyDxfNumericCode(
  f: EntityFields,
  code: number,
  num: number,
  intVal: number,
): void {
  if (Number.isFinite(intVal) && applyDxfIntCode(f, code, intVal)) return;
  if (!Number.isFinite(num)) return;
  applyDxfFloatCode(f, code, num);
}

function applyDxfFloatCode(f: EntityFields, code: number, num: number): void {
  switch (code) {
    case 11:
      f.x2 = num;
      f.hasPt2 = true;
      break;
    case 21:
      f.y2 = num;
      f.hasPt2 = true;
      break;
    case 13:
      f.x3 = num;
      f.hasPt3 = true;
      break;
    case 23:
      f.y3 = num;
      f.hasPt3 = true;
      break;
    case 14:
      f.x4 = num;
      f.hasPt4 = true;
      break;
    case 24:
      f.y4 = num;
      f.hasPt4 = true;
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

export function buildEntityMeta(f: EntityFields): DxfEntityMeta {
  return {
    ...(f.layer ? { layer: f.layer } : {}),
    ...(f.hasColor ? { colorIndex: f.colorIndex } : {}),
    ...(f.hasTrueColor ? { trueColor: f.trueColor } : {}),
  };
}
