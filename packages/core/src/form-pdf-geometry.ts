import { VellumError } from "./errors.js";
import type { NormalizedRect } from "./types.js";

export interface PdfBoxRect {
  x0: number;
  y0: number;
  width: number;
  height: number;
}

export interface PageGeometry {
  box: PdfBoxRect;
  rotate: 0 | 90 | 180 | 270;
}

function parseRefList(raw: string): number[] {
  return [...raw.matchAll(/(\d+)\s+\d+\s+R/g)]
    .map((m) => Number.parseInt(m[1] ?? "0", 10))
    .filter((n) => n > 0);
}

function resolveKidsArrayBody(
  pagesBody: string,
  objMap: ReadonlyMap<number, string>,
): string | null {
  const inlineMatch = /\/Kids\s*\[([\s\S]*?)\]/.exec(pagesBody);
  if (inlineMatch?.[1] !== undefined) return inlineMatch[1];
  const refMatch = /\/Kids\s+(\d+)\s+\d+\s+R\b/.exec(pagesBody);
  if (!refMatch?.[1]) return null;
  const arrBody = objMap.get(Number.parseInt(refMatch[1], 10));
  if (!arrBody) return null;
  const bracket = /\[([\s\S]*?)\]/.exec(arrBody);
  return bracket?.[1] ?? null;
}

function walkPageTree(
  objNum: number,
  objMap: ReadonlyMap<number, string>,
  out: number[],
  visited: Set<number>,
): void {
  if (visited.has(objNum)) return;
  visited.add(objNum);
  const body = objMap.get(objNum);
  if (!body) return;
  if (/\/Type\s*\/Pages\b/.test(body)) {
    const kidsRaw = resolveKidsArrayBody(body, objMap);
    if (!kidsRaw) return;
    for (const child of parseRefList(kidsRaw)) {
      walkPageTree(child, objMap, out, visited);
    }
    return;
  }
  if (/\/Type\s*\/Page\b(?!s)/.test(body)) {
    out.push(objNum);
  }
}

/**
 * Resolves PDF page object numbers in true page-tree order, supporting both inline
 * and indirect `/Kids` arrays (#584). Throws instead of falling back to object order.
 */
export function resolveOrderedPageObjNums(
  rootObjNum: number,
  objMap: ReadonlyMap<number, string>,
): number[] {
  const out: number[] = [];
  const rootBody = objMap.get(rootObjNum) ?? "";
  const pagesRef = /\/Pages\s+(\d+)\s+\d+\s+R/.exec(rootBody)?.[1];
  if (pagesRef) {
    walkPageTree(Number.parseInt(pagesRef, 10), objMap, out, new Set());
    if (out.length === 0) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Cannot resolve PDF page tree order (missing or indirect /Kids target).",
      );
    }
    return out;
  }
  for (const [objNum, body] of objMap) {
    if (/\/Type\s*\/Page\b(?!s)/.test(body)) out.push(objNum);
  }
  return out;
}

function parseBoxFromDict(body: string, key: "CropBox" | "MediaBox"): PdfBoxRect | null {
  const match = new RegExp(
    `/${key}\\s*\\[\\s*([-\\d.]+)\\s+([-\\d.]+)\\s+([-\\d.]+)\\s+([-\\d.]+)\\s*\\]`,
  ).exec(body);
  if (!match) return null;
  const x1 = Number.parseFloat(match[1] ?? "0");
  const y1 = Number.parseFloat(match[2] ?? "0");
  const x2 = Number.parseFloat(match[3] ?? "0");
  const y2 = Number.parseFloat(match[4] ?? "0");
  if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
  const x0 = Math.min(x1, x2);
  const y0 = Math.min(y1, y2);
  const width = Math.abs(x2 - x1);
  const height = Math.abs(y2 - y1);
  return width > 0 && height > 0 ? { x0, y0, width, height } : null;
}

function normalizeRotate(raw: number): 0 | 90 | 180 | 270 {
  const norm = ((Math.round(raw) % 360) + 360) % 360;
  if (norm === 90 || norm === 180 || norm === 270) return norm;
  return 0;
}

/**
 * Walks the `/Parent` chain to resolve inherited `/CropBox` (preferred over `/MediaBox`, #586)
 * and inherited `/Rotate` (#537).
 */
export function resolvePageGeometry(
  pageObjNum: number,
  objMap: ReadonlyMap<number, string>,
  fallbackSize: { width: number; height: number },
): PageGeometry {
  let cropBox: PdfBoxRect | null = null;
  let mediaBox: PdfBoxRect | null = null;
  let rotate: (0 | 90 | 180 | 270) | null = null;
  const visited = new Set<number>();
  let cur: number | null = pageObjNum;
  while (cur !== null && !visited.has(cur)) {
    visited.add(cur);
    const body: string = objMap.get(cur) ?? "";
    if (cropBox === null) cropBox = parseBoxFromDict(body, "CropBox");
    if (mediaBox === null) mediaBox = parseBoxFromDict(body, "MediaBox");
    if (rotate === null) {
      const rotMatch = /\/Rotate\s+(-?\d+)/.exec(body);
      if (rotMatch?.[1]) rotate = normalizeRotate(Number.parseInt(rotMatch[1], 10));
    }
    const parentRef: string | undefined = /\/Parent\s+(\d+)\s+\d+\s+R/.exec(body)?.[1];
    cur = parentRef ? Number.parseInt(parentRef, 10) : null;
  }
  return {
    box: cropBox ??
      mediaBox ?? { x0: 0, y0: 0, width: fallbackSize.width, height: fallbackSize.height },
    rotate: rotate ?? 0,
  };
}

function mapVisualPointToPdf(nx: number, ny: number, geom: PageGeometry): { x: number; y: number } {
  const { x0, y0, width: w, height: h } = geom.box;
  switch (geom.rotate) {
    case 90:
      return { x: x0 + ny * w, y: y0 + nx * h };
    case 180:
      return { x: x0 + (1 - nx) * w, y: y0 + ny * h };
    case 270:
      return { x: x0 + (1 - ny) * w, y: y0 + (1 - nx) * h };
    default:
      return { x: x0 + nx * w, y: y0 + (1 - ny) * h };
  }
}

export function normalizedRectToPdfRect(
  rect: NormalizedRect,
  geom: PageGeometry,
): [number, number, number, number] {
  const p1 = mapVisualPointToPdf(rect.left, rect.top, geom);
  const p2 = mapVisualPointToPdf(rect.left + rect.width, rect.top + rect.height, geom);
  return [
    Number(Math.min(p1.x, p2.x).toFixed(2)),
    Number(Math.min(p1.y, p2.y).toFixed(2)),
    Number(Math.max(p1.x, p2.x).toFixed(2)),
    Number(Math.max(p1.y, p2.y).toFixed(2)),
  ];
}
