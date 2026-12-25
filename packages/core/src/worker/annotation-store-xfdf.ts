import type {
  Annotation,
  AnnotationPoint,
  AnnotationRect,
  AnnotationStatus,
} from "../annotation-types.js";
import type { PageInfo } from "../types.js";

const DEFAULT_PAGE_W = 612;
const DEFAULT_PAGE_H = 792;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export function rotatePointCw(pt: AnnotationPoint, deg: 90 | 180 | 270): AnnotationPoint {
  if (deg === 90) return { x: clamp01(1 - pt.y), y: clamp01(pt.x) };
  if (deg === 180) return { x: clamp01(1 - pt.x), y: clamp01(1 - pt.y) };
  return { x: clamp01(pt.y), y: clamp01(1 - pt.x) };
}

export function rotateRectCw(r: AnnotationRect, deg: 90 | 180 | 270): AnnotationRect {
  if (deg === 90) {
    return { x: clamp01(1 - (r.y + r.height)), y: clamp01(r.x), width: r.height, height: r.width };
  }
  if (deg === 180) {
    return {
      x: clamp01(1 - (r.x + r.width)),
      y: clamp01(1 - (r.y + r.height)),
      width: r.width,
      height: r.height,
    };
  }
  return { x: clamp01(r.y), y: clamp01(1 - (r.x + r.width)), width: r.height, height: r.width };
}

export function rotateAnnotationCoords(annot: Annotation, deg: 90 | 180 | 270): Annotation {
  const rect = rotateRectCw(annot.rect, deg);
  const k = annot.kind;
  switch (k.type) {
    case "highlight":
    case "underline":
    case "strikeOut":
      return { ...annot, rect, kind: { ...k, quads: k.quads.map((q) => rotateRectCw(q, deg)) } };
    case "ink":
      return {
        ...annot,
        rect,
        kind: { ...k, strokes: k.strokes.map((s) => s.map((p) => rotatePointCw(p, deg))) },
      };
    case "arrow":
      return {
        ...annot,
        rect,
        kind: { ...k, start: rotatePointCw(k.start, deg), end: rotatePointCw(k.end, deg) },
      };
    case "polygon":
      return {
        ...annot,
        rect,
        kind: { ...k, vertices: k.vertices.map((p) => rotatePointCw(p, deg)) },
      };
    case "callout":
      return {
        ...annot,
        rect,
        kind: { ...k, anchor: rotatePointCw(k.anchor, deg), knee: rotatePointCw(k.knee, deg) },
      };
    default:
      return { ...annot, rect };
  }
}

function getPageDim(pages: PageInfo[], pageIndex: number): { width: number; height: number } {
  const p = pages[pageIndex];
  return p && p.width > 0 && p.height > 0
    ? { width: p.width, height: p.height }
    : { width: DEFAULT_PAGE_W, height: DEFAULT_PAGE_H };
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function toHexRgb(c: Annotation["color"]): string {
  const h = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, "0");
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`.toUpperCase();
}

export function formatXfdfDate(raw: string): string {
  const t = raw.trim();
  if (t.startsWith("D:")) return t;
  const digits = t.replaceAll(/\D/g, "");
  if (digits.length >= 14) return `D:${digits.slice(0, 14)}Z`;
  return t;
}

function statusToXfdf(status: AnnotationStatus): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function denormRect(r: AnnotationRect, pw: number, ph: number) {
  return {
    x1: r.x * pw,
    x2: (r.x + r.width) * pw,
    yBottom: ph - (r.y + r.height) * ph,
    yTop: ph - r.y * ph,
  };
}

function denormPoint(p: AnnotationPoint, pw: number, ph: number) {
  return { x: p.x * pw, y: ph - p.y * ph };
}

function tagForKind(kind: Annotation["kind"]): string {
  if (kind.type === "highlight" || kind.type === "underline") return kind.type;
  if (kind.type === "strikeOut") return "strikeout";
  if (kind.type === "rectangle" || kind.type === "cloud") return "square";
  if (kind.type === "freeText" || kind.type === "callout") return "freetext";
  if (kind.type === "note") return "text";
  if (kind.type === "signature" || kind.type === "stamp") return "stamp";
  if (kind.type === "arrow") return "line";
  if (kind.type === "polygon") return kind.closed === false ? "polyline" : "polygon";
  return kind.type;
}

function serializeBody(tag: string, kind: Annotation["kind"], pw: number, ph: number): string {
  switch (kind.type) {
    case "highlight":
    case "underline":
    case "strikeOut": {
      if (kind.quads.length === 0) return " />\n";
      const coords = kind.quads
        .map((q) => {
          const d = denormRect(q, pw, ph);
          return `${d.x1.toFixed(4)},${d.yTop.toFixed(4)},${d.x2.toFixed(4)},${d.yTop.toFixed(4)},${d.x1.toFixed(4)},${d.yBottom.toFixed(4)},${d.x2.toFixed(4)},${d.yBottom.toFixed(4)}`;
        })
        .join(",");
      return ` coords="${coords}" />\n`;
    }
    case "rectangle": {
      const fill = kind.fill ? ` interior-color="${toHexRgb(kind.fill)}"` : "";
      return ` width="${kind.strokeWidth.toFixed(4)}"${fill} />\n`;
    }
    case "cloud":
      return ` style="cloudy" width="${kind.strokeWidth.toFixed(4)}" />\n`;
    case "arrow": {
      const s = denormPoint(kind.start, pw, ph);
      const e = denormPoint(kind.end, pw, ph);
      return ` start="${s.x.toFixed(4)},${s.y.toFixed(4)}" end="${e.x.toFixed(4)},${e.y.toFixed(4)}" head="OpenArrow" width="${kind.strokeWidth.toFixed(4)}" />\n`;
    }
    case "polygon": {
      const verts = kind.vertices
        .map((v) => {
          const p = denormPoint(v, pw, ph);
          return `${p.x.toFixed(4)},${p.y.toFixed(4)}`;
        })
        .join(";");
      return ` width="${kind.strokeWidth.toFixed(4)}"><vertices>${verts}</vertices></${tag}>\n`;
    }
    case "ink": {
      const gestures = kind.strokes
        .map(
          (s) =>
            `<gesture>${s
              .map((pt) => {
                const p = denormPoint(pt, pw, ph);
                return `${p.x.toFixed(4)},${p.y.toFixed(4)}`;
              })
              .join(";")}</gesture>`,
        )
        .join("");
      return ` width="${kind.strokeWidth.toFixed(4)}"><inklist>${gestures}</inklist></${tag}>\n`;
    }
    case "freeText":
      return ` fontsize="${kind.fontSize.toFixed(2)}"><contents>${escapeXml(kind.text)}</contents></${tag}>\n`;
    case "callout": {
      const a = denormPoint(kind.anchor, pw, ph);
      const k = denormPoint(kind.knee, pw, ph);
      return ` intent="FreeTextCallout" callout="${a.x.toFixed(4)},${a.y.toFixed(4)},${k.x.toFixed(4)},${k.y.toFixed(4)}"><contents>${escapeXml(kind.text)}</contents></${tag}>\n`;
    }
    case "note":
      return `><contents>${escapeXml(kind.contents)}</contents></${tag}>\n`;
    case "watermark":
      return ` wm-opacity="${kind.opacity.toFixed(2)}" rotation="${kind.rotationDeg.toFixed(2)}"><contents>${escapeXml(kind.text)}</contents></${tag}>\n`;
    case "stamp": {
      const img = kind.imageDataUrl
        ? `><imagedata>${escapeXml(kind.imageDataUrl)}</imagedata></${tag}>\n`
        : " />\n";
      return ` subject="Stamp" icon="${escapeXml(kind.label)}"${img}`;
    }
    case "signature":
      return kind.imageDataUrl
        ? `><imagedata>${escapeXml(kind.imageDataUrl)}</imagedata></${tag}>\n`
        : " />\n";
    default:
      return " />\n";
  }
}

/**
 * Serializes annotations to ISO XFDF XML with PDF bottom-left point coordinates (#516, #518).
 * Used when the prebuilt Rust WASM module does not yet export `_vellum_rs_store_export_xfdf_with_page_sizes`.
 */
export function serializeAnnotationsToPdfXfdf(
  annotations: Annotation[],
  pages: PageInfo[],
): string {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve">',
    "  <annots>",
  ];
  for (const a of annotations) {
    const { width: pw, height: ph } = getPageDim(pages, a.pageIndex);
    const tag = tagForKind(a.kind);
    const d = denormRect(a.rect, pw, ph);
    let attrs = `page="${a.pageIndex}" name="${escapeXml(a.id)}" rect="${d.x1.toFixed(4)},${d.yBottom.toFixed(4)},${d.x2.toFixed(4)},${d.yTop.toFixed(4)}" color="${toHexRgb(a.color)}" opacity="${(a.color.a / 255).toFixed(2)}"`;
    if (a.author) attrs += ` title="${escapeXml(a.author)}"`;
    if (a.createdAt?.trim()) {
      const ts = escapeXml(formatXfdfDate(a.createdAt));
      attrs += ` creationdate="${ts}" date="${ts}"`;
    }
    if (a.inReplyTo) attrs += ` inreplyto="${escapeXml(a.inReplyTo)}"`;
    if (a.status) attrs += ` state="${statusToXfdf(a.status)}"`;
    lines.push(`    <${tag} ${attrs}${serializeBody(tag, a.kind, pw, ph).trimEnd()}`);
  }
  lines.push("  </annots>", "</xfdf>", "");
  return lines.join("\n");
}

function normNums(raw: string, pw: number, ph: number, isQuad: boolean): string {
  const nums = raw
    .split(",")
    .map((s) => Number.parseFloat(s.trim()))
    .filter(Number.isFinite);
  if (nums.length < 4 || !nums.some((n) => n > 2)) return raw;
  const mapped = nums.map((n, i) => (i % 2 === 0 ? clamp01(n / pw) : clamp01((ph - n) / ph)));
  if (!isQuad && mapped.length === 4) {
    const x1 = Math.min(mapped[0], mapped[2]);
    const y1 = Math.min(mapped[1], mapped[3]);
    const x2 = Math.max(mapped[0], mapped[2]);
    const y2 = Math.max(mapped[1], mapped[3]);
    return [x1, y1, x2, y2].map((v) => v.toFixed(6)).join(",");
  }
  return mapped.map((v) => v.toFixed(6)).join(",");
}

function normPairList(raw: string, pw: number, ph: number): string {
  const pairs = raw.split(";").filter((s) => s.trim().length > 0);
  const parsed = pairs.map((p) => p.split(",").map((s) => Number.parseFloat(s.trim())));
  if (!parsed.some((p) => p.length === 2 && ((p[0] ?? 0) > 2 || (p[1] ?? 0) > 2))) return raw;
  return parsed
    .map((p) => {
      if (p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return "";
      return `${clamp01(p[0] / pw).toFixed(6)},${clamp01((ph - p[1]) / ph).toFixed(6)}`;
    })
    .filter(Boolean)
    .join(";");
}

/**
 * Pre-normalizes PDF-point XFDF coordinates per page into top-down `[0..1]` space for
 * prebuilt WASM builds that still assume Letter dimensions (#516).
 * Legacy `[0..1]` XFDF files are left untouched.
 */
export function normalizeXfdfForPageSizes(xfdf: string, pages: PageInfo[]): string {
  return xfdf.replace(
    /<(highlight|underline|strikeout|square|line|polyline|polygon|ink|freetext|text|redact|watermark|stamp)\b([^>]*?)(\/?)>/g,
    (full, _tag: string, rawAttrs: string, selfClose: string) => {
      const pageMatch = /\bpage\s*=\s*["'](\d+)["']/.exec(rawAttrs);
      if (!pageMatch) return full;
      const pageIdx = Number.parseInt(pageMatch[1] ?? "0", 10);
      const { width: pw, height: ph } = getPageDim(pages, pageIdx);
      const nextAttrs = rawAttrs
        .replace(/\brect\s*=\s*(["'])([^"']+)\1/, (_m, q: string, val: string) => {
          const n = normNums(val, pw, ph, false);
          return `rect=${q}${n}${q}`;
        })
        .replace(/\bcoords\s*=\s*(["'])([^"']+)\1/, (_m, q: string, val: string) => {
          const n = normNums(val, pw, ph, true);
          return `coords=${q}${n}${q}`;
        })
        .replace(
          /\b(start|end|callout)\s*=\s*(["'])([^"']+)\2/,
          (_m, name: string, q: string, val: string) => {
            const nums = val.split(",").map((s) => Number.parseFloat(s.trim()));
            if (nums.length < 2 || !nums.some((v) => v > 2)) return `${name}=${q}${val}${q}`;
            const out = nums
              .map((v, i) => (i % 2 === 0 ? clamp01(v / pw) : clamp01((ph - v) / ph)).toFixed(6))
              .join(",");
            return `${name}=${q}${out}${q}`;
          },
        );
      return `<${_tag}${nextAttrs}${selfClose}>`;
    },
  );
}

/** Normalizes `<vertices>` and `<gesture>` pairs inside elements referencing pages with PDF coords. */
export function normalizeXfdfBodyForPageSizes(xfdf: string, pages: PageInfo[]): string {
  const step1 = normalizeXfdfForPageSizes(xfdf, pages);
  return step1.replace(
    /<(polyline|polygon|line|ink)\b([^>]*page\s*=\s*["'](\d+)["'][^>]*)>([\s\S]*?)<\/\1>/g,
    (full, tag: string, attrs: string, pageStr: string, body: string) => {
      const { width: pw, height: ph } = getPageDim(pages, Number.parseInt(pageStr, 10));
      const nextBody = body
        .replace(
          /<vertices>([\s\S]*?)<\/vertices>/g,
          (_m, inner: string) => `<vertices>${normPairList(inner, pw, ph)}</vertices>`,
        )
        .replace(
          /<gesture>([\s\S]*?)<\/gesture>/g,
          (_m, inner: string) => `<gesture>${normPairList(inner, pw, ph)}</gesture>`,
        );
      return nextBody === body ? full : `<${tag}${attrs}>${nextBody}</${tag}>`;
    },
  );
}
