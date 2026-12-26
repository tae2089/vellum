import type { PageInfo } from "../types.js";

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

function normalizeWidthAttr(rawAttrs: string, tag: string, visualW: number): string {
  const widthRe = /\bwidth\s*=\s*(["'])([^"']+)\1/;
  const m = widthRe.exec(rawAttrs);
  if (m) {
    const v = Number.parseFloat(m[2] ?? "");
    if (Number.isFinite(v) && v >= 1) {
      const norm = Math.max(0, Math.min(1, v / visualW)).toFixed(6);
      return rawAttrs.replace(widthRe, `width=${m[1]}${norm}${m[1]}`);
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

function normNums(raw: string, geom: PageGeom, isQuad: boolean): string {
  const nums = raw
    .split(",")
    .map((s) => Number.parseFloat(s.trim()))
    .filter(Number.isFinite);
  if (nums.length < 4 || !nums.some((n) => n > 2)) return raw;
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
    return [x1, y1, x2, y2].map((v) => v.toFixed(6)).join(",");
  }
  return mapped.map((v) => v.toFixed(6)).join(",");
}

function normPairList(raw: string, geom: PageGeom): string {
  const pairs = raw.split(";").filter((s) => s.trim().length > 0);
  const parsed = pairs.map((p) => p.split(",").map((s) => Number.parseFloat(s.trim())));
  if (!parsed.some((p) => p.length === 2 && ((p[0] ?? 0) > 2 || (p[1] ?? 0) > 2))) return raw;
  return parsed
    .map((p) => {
      if (p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return "";
      const np = normPoint(p[0] ?? 0, p[1] ?? 0, geom);
      return `${np.x.toFixed(6)},${np.y.toFixed(6)}`;
    })
    .filter(Boolean)
    .join(";");
}

/**
 * Pre-normalizes PDF-point XFDF coordinates, `/Rotate`, `/CropBox`, and point-unit stroke
 * widths per page into top-down `[0..1]` space for prebuilt WASM builds (#516, #1021, #1029).
 * Legacy `[0..1]` XFDF files are left untouched.
 */
export function normalizeXfdfForPageSizes(xfdf: string, pages: PageInfo[]): string {
  return xfdf.replace(
    /<(highlight|underline|strikeout|square|line|polyline|polygon|ink|freetext|text|redact|watermark|stamp)\b([^>]*?)(\/?)>/g,
    (full, tag: string, rawAttrs: string, selfClose: string) => {
      const pageMatch = /\bpage\s*=\s*["'](\d+)["']/.exec(rawAttrs);
      if (!pageMatch) return full;
      const pageIdx = Number.parseInt(pageMatch[1] ?? "0", 10);
      const geom = getPageGeom(pages, pageIdx);
      let nextAttrs = rawAttrs
        .replace(/\brect\s*=\s*(["'])([^"']+)\1/, (_m, q: string, val: string) => {
          return `rect=${q}${normNums(val, geom, false)}${q}`;
        })
        .replace(/\bcoords\s*=\s*(["'])([^"']+)\1/, (_m, q: string, val: string) => {
          return `coords=${q}${normNums(val, geom, true)}${q}`;
        })
        .replace(
          /\b(start|end|callout)\s*=\s*(["'])([^"']+)\2/g,
          (_m, name: string, q: string, val: string) => {
            const nums = val.split(",").map((s) => Number.parseFloat(s.trim()));
            if (nums.length < 2 || !nums.some((v) => v > 2)) return `${name}=${q}${val}${q}`;
            const out: string[] = [];
            for (let i = 0; i + 1 < nums.length; i += 2) {
              const np = normPoint(nums[i] ?? 0, nums[i + 1] ?? 0, geom);
              out.push(np.x.toFixed(6), np.y.toFixed(6));
            }
            return `${name}=${q}${out.join(",")}${q}`;
          },
        );
      nextAttrs = normalizeWidthAttr(nextAttrs, tag, geom.visualW);
      return `<${tag}${nextAttrs}${selfClose}>`;
    },
  );
}

/** Normalizes `<vertices>` and `<gesture>` pairs inside elements referencing pages with PDF coords. */
export function normalizeXfdfBodyForPageSizes(xfdf: string, pages: PageInfo[]): string {
  const step1 = normalizeXfdfForPageSizes(xfdf, pages);
  return step1.replace(
    /<(polyline|polygon|line|ink)\b([^>]*page\s*=\s*["'](\d+)["'][^>]*)>([\s\S]*?)<\/\1>/g,
    (full, tag: string, attrs: string, pageStr: string, body: string) => {
      const geom = getPageGeom(pages, Number.parseInt(pageStr, 10));
      const nextBody = body
        .replace(
          /<vertices>([\s\S]*?)<\/vertices>/g,
          (_m, inner: string) => `<vertices>${normPairList(inner, geom)}</vertices>`,
        )
        .replace(
          /<gesture>([\s\S]*?)<\/gesture>/g,
          (_m, inner: string) => `<gesture>${normPairList(inner, geom)}</gesture>`,
        );
      return nextBody === body ? full : `<${tag}${attrs}>${nextBody}</${tag}>`;
    },
  );
}
