import type { PageInfo } from "../types.js";
import {
  type AnnotSpan,
  assertXfdfInputSize,
  MAX_XFDF_ANNOTATION_COUNT,
  MAX_XFDF_INPUT_BYTES,
  scanAnnotationSpans,
} from "./annotation-store-xfdf-scan.js";

export { MAX_XFDF_ANNOTATION_COUNT, MAX_XFDF_INPUT_BYTES };

const DEFAULT_PAGE_W = 612;
const DEFAULT_PAGE_H = 792;

export function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export interface PageGeom {
  cropBox: readonly [number, number, number, number];
  rotation: 0 | 90 | 180 | 270;
  visualW: number;
  visualH: number;
}

export function hasCustomPageGeometry(pages: PageInfo[]): boolean {
  return pages.some(
    (p) => p.rotation !== 0 || (p.cropBox && (p.cropBox[0] !== 0 || p.cropBox[1] !== 0)),
  );
}

export function getPageGeom(pages: PageInfo[], pageIndex: number): PageGeom {
  const p = pages[pageIndex];
  if (!p || p.width <= 0 || p.height <= 0) {
    return {
      cropBox: [0, 0, DEFAULT_PAGE_W, DEFAULT_PAGE_H],
      rotation: 0,
      visualW: DEFAULT_PAGE_W,
      visualH: DEFAULT_PAGE_H,
    };
  }
  const rotation = p.rotation;
  if (p.cropBox && p.cropBox[2] > p.cropBox[0] && p.cropBox[3] > p.cropBox[1]) {
    const cw = p.cropBox[2] - p.cropBox[0];
    const ch = p.cropBox[3] - p.cropBox[1];
    const rotated = rotation === 90 || rotation === 270;
    return {
      cropBox: p.cropBox,
      rotation,
      visualW: rotated ? ch : cw,
      visualH: rotated ? cw : ch,
    };
  }
  const rotated = rotation === 90 || rotation === 270;
  const cw = rotated ? p.height : p.width;
  const ch = rotated ? p.width : p.height;
  return {
    cropBox: [0, 0, cw, ch],
    rotation,
    visualW: p.width,
    visualH: p.height,
  };
}

export function widthToPdfPt(w: number, visualW: number): number {
  return w > 0 && w < 1 ? w * visualW : w;
}

function normPoint(px: number, py: number, geom: PageGeom): { x: number; y: number } {
  const [cx0, cy0, cx1, cy1] = geom.cropBox;
  const cw = Math.max(1e-3, cx1 - cx0);
  const ch = Math.max(1e-3, cy1 - cy0);
  if (geom.rotation === 90) {
    return { x: clamp01((py - cy0) / ch), y: clamp01((px - cx0) / cw) };
  }
  if (geom.rotation === 180) {
    return { x: clamp01((cx1 - px) / cw), y: clamp01((py - cy0) / ch) };
  }
  if (geom.rotation === 270) {
    return { x: clamp01((cy1 - py) / ch), y: clamp01((cx1 - px) / cw) };
  }
  return { x: clamp01((px - cx0) / cw), y: clamp01((cy1 - py) / ch) };
}

function normalizeWidthAttr(
  rawAttrs: string,
  tag: string,
  visualW: number,
  hasPdfCoords: boolean,
): string {
  const widthRe = /(^|\s)width\s*=\s*(["'])([^"']+)\2/;
  const m = widthRe.exec(rawAttrs);
  if (m) {
    const v = Number.parseFloat(m[3] ?? "");
    const isPointWidth = hasPdfCoords ? v > 0 : v >= 1;
    if (Number.isFinite(v) && isPointWidth) {
      const norm = Math.max(0, Math.min(1, v / visualW)).toFixed(6);
      return rawAttrs.replace(widthRe, `${m[1] ?? ""}width=${m[2]}${norm}${m[2]}`);
    }
    return rawAttrs;
  }
  let defaultPt = 0;
  if (tag === "square") defaultPt = /\bstyle\s*=\s*["']cloudy["']/.test(rawAttrs) ? 1.5 : 1.0;
  else if (tag === "line" || tag === "polygon" || tag === "polyline" || tag === "ink") {
    defaultPt = 2.0;
  }
  if (defaultPt <= 0) return rawAttrs;
  const norm = Math.max(0, Math.min(1, defaultPt / visualW)).toFixed(6);
  return `${rawAttrs} width="${norm}"`;
}

function normNums(raw: string, geom: PageGeom, isQuad: boolean): { text: string; isPdf: boolean } {
  const nums = raw
    .split(",")
    .map((s) => Number.parseFloat(s.trim()))
    .filter(Number.isFinite);
  if (nums.length < 4 || !nums.some((n) => n > 2)) return { text: raw, isPdf: false };
  const mapped: number[] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    const pt = normPoint(nums[i] ?? 0, nums[i + 1] ?? 0, geom);
    mapped.push(pt.x, pt.y);
  }
  if (!isQuad && mapped.length === 4) {
    const x1 = Math.min(mapped[0] ?? 0, mapped[2] ?? 0);
    const y1 = Math.min(mapped[1] ?? 0, mapped[3] ?? 0);
    const x2 = Math.max(mapped[0] ?? 0, mapped[2] ?? 0);
    const y2 = Math.max(mapped[1] ?? 0, mapped[3] ?? 0);
    return { text: [x1, y1, x2, y2].map((v) => v.toFixed(6)).join(","), isPdf: true };
  }
  return { text: mapped.map((v) => v.toFixed(6)).join(","), isPdf: true };
}

function normPairList(raw: string, geom: PageGeom): { text: string; isPdf: boolean } {
  const pairs = raw.split(";").filter((s) => s.trim().length > 0);
  const parsed = pairs.map((p) => p.split(",").map((s) => Number.parseFloat(s.trim())));
  if (!parsed.some((p) => p.length === 2 && ((p[0] ?? 0) > 2 || (p[1] ?? 0) > 2))) {
    return { text: raw, isPdf: false };
  }
  const text = parsed
    .map((p) => {
      if (p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return "";
      const np = normPoint(p[0] ?? 0, p[1] ?? 0, geom);
      return `${np.x.toFixed(6)},${np.y.toFixed(6)}`;
    })
    .filter(Boolean)
    .join(";");
  return { text, isPdf: true };
}

function normalizeBodyTag(
  body: string,
  tagName: "vertices" | "gesture",
  geom: PageGeom,
): { text: string; changed: boolean; isPdf: boolean } {
  const open = `<${tagName}>`;
  const close = `</${tagName}>`;
  let cursor = 0;
  let changed = false;
  let isPdf = false;
  const parts: string[] = [];
  while (cursor < body.length) {
    const start = body.indexOf(open, cursor);
    if (start === -1) break;
    const innerStart = start + open.length;
    const end = body.indexOf(close, innerStart);
    if (end === -1) break;
    const inner = body.slice(innerStart, end);
    const norm = normPairList(inner, geom);
    if (norm.isPdf) isPdf = true;
    if (norm.text !== inner) {
      parts.push(body.slice(cursor, innerStart), norm.text, close);
      changed = true;
    } else {
      parts.push(body.slice(cursor, end + close.length));
    }
    cursor = end + close.length;
  }
  if (!changed) return { text: body, changed: false, isPdf };
  parts.push(body.slice(cursor));
  return { text: parts.join(""), changed: true, isPdf };
}

function normalizeCoordsInAttrs(
  rawAttrs: string,
  geom: PageGeom,
): { attrs: string; isPdf: boolean } {
  let isPdf = false;
  const attrs = rawAttrs
    .replace(/\brect\s*=\s*(["'])([^"']+)\1/, (_m, q: string, val: string) => {
      const norm = normNums(val, geom, false);
      if (norm.isPdf) isPdf = true;
      return `rect=${q}${norm.text}${q}`;
    })
    .replace(/\bcoords\s*=\s*(["'])([^"']+)\1/, (_m, q: string, val: string) => {
      const norm = normNums(val, geom, true);
      if (norm.isPdf) isPdf = true;
      return `coords=${q}${norm.text}${q}`;
    })
    .replace(
      /\b(start|end|callout)\s*=\s*(["'])([^"']+)\2/g,
      (_m, name: string, q: string, val: string) => {
        const nums = val.split(",").map((s) => Number.parseFloat(s.trim()));
        if (nums.length < 2 || !nums.some((v) => v > 2)) return `${name}=${q}${val}${q}`;
        isPdf = true;
        const out: string[] = [];
        for (let i = 0; i + 1 < nums.length; i += 2) {
          const np = normPoint(nums[i] ?? 0, nums[i + 1] ?? 0, geom);
          out.push(np.x.toFixed(6), np.y.toFixed(6));
        }
        return `${name}=${q}${out.join(",")}${q}`;
      },
    );
  return { attrs, isPdf };
}

function normalizeSpan(xfdf: string, span: AnnotSpan, pages: PageInfo[]): string {
  const rawAttrs = xfdf.slice(span.attrStart, span.attrEnd);
  const pageMatch = /(?:^|\s)page\s*=\s*["'](\d+)["']/.exec(rawAttrs);
  if (!pageMatch) return xfdf.slice(span.tagStart, span.endPos);
  const pageIdx = Number.parseInt(pageMatch[1] ?? "0", 10);
  const geom = getPageGeom(pages, pageIdx);
  const attrResult = normalizeCoordsInAttrs(rawAttrs, geom);
  let hasPdfCoords = attrResult.isPdf;
  let body = "";
  if (span.bodyStart >= 0) {
    const rawBody = xfdf.slice(span.bodyStart, span.bodyEnd);
    const vRes = normalizeBodyTag(rawBody, "vertices", geom);
    const gRes = normalizeBodyTag(vRes.text, "gesture", geom);
    if (vRes.isPdf || gRes.isPdf) hasPdfCoords = true;
    body = gRes.text;
  }
  const nextAttrs = normalizeWidthAttr(attrResult.attrs, span.tag, geom.visualW, hasPdfCoords);
  const open = `<${span.tag}${nextAttrs}${span.selfClose ? "/" : ""}>`;
  if (span.bodyStart < 0) return open;
  return `${open}${body}</${span.tag}>`;
}

function normalizeXfdfInternal(xfdf: string, pages: PageInfo[], includeBody: boolean): string {
  assertXfdfInputSize(xfdf);
  const spans = scanAnnotationSpans(xfdf, includeBody);
  if (spans.length === 0) return xfdf;
  const out: string[] = [];
  let cursor = 0;
  for (const span of spans) {
    out.push(xfdf.slice(cursor, span.tagStart), normalizeSpan(xfdf, span, pages));
    cursor = span.endPos;
  }
  out.push(xfdf.slice(cursor));
  return out.join("");
}

/**
 * Pre-normalizes PDF-point XFDF coordinates, `/Rotate`, `/CropBox`, and point-unit stroke
 * widths (including sub-1pt widths when coordinates are in points) per page into top-down
 * `[0..1]` space for prebuilt WASM builds (#516, #1021, #1029, #1382, #1524).
 * Legacy `[0..1]` XFDF files are left untouched.
 */
export function normalizeXfdfForPageSizes(xfdf: string, pages: PageInfo[]): string {
  return normalizeXfdfInternal(xfdf, pages, false);
}

/** Normalizes attributes plus `<vertices>` and `<gesture>` pairs in a single linear pass (#1382, #1524). */
export function normalizeXfdfBodyForPageSizes(xfdf: string, pages: PageInfo[]): string {
  return normalizeXfdfInternal(xfdf, pages, true);
}
