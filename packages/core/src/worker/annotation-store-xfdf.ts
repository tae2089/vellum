import type {
  Annotation,
  AnnotationPoint,
  AnnotationRect,
  AnnotationStatus,
} from "../annotation-types.js";
import type { PageInfo } from "../types.js";
import { shapeNote } from "./annotation-shape-note.js";
import {
  clamp01,
  getPageGeom,
  hasCustomPageGeometry,
  normalizeXfdfBodyForPageSizes,
  normalizeXfdfForPageSizes,
  type PageGeom,
  widthToPdfPt,
} from "./annotation-store-xfdf-norm.js";

export { hasCustomPageGeometry, normalizeXfdfBodyForPageSizes, normalizeXfdfForPageSizes };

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

function stripIllegalXmlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      (code >= 0x20 && code <= 0xd7ff) ||
      (code >= 0xe000 && code <= 0xfffd)
    ) {
      out += value[i];
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += value[i] + value[i + 1];
        i += 1;
      }
    }
  }
  return out;
}

function escapeXml(value: string): string {
  return stripIllegalXmlChars(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function normalizeLineEnding(raw: string | null | undefined): string {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed.toLowerCase() === "none") return "None";
  return trimmed;
}

function formatDefaultAppearance(color: Annotation["color"], fontSize: number): string {
  const r = (Math.max(0, Math.min(255, color.r)) / 255).toFixed(4);
  const g = (Math.max(0, Math.min(255, color.g)) / 255).toFixed(4);
  const b = (Math.max(0, Math.min(255, color.b)) / 255).toFixed(4);
  return `${r} ${g} ${b} rg /Helv ${fontSize.toFixed(2)} Tf`;
}

function formatDefaultStyle(color: Annotation["color"], fontSize: number): string {
  return `font: Helvetica,sans-serif ${fontSize.toFixed(2)}pt; color:${toHexRgb(color)}`;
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
  if (digits.length >= 14) {
    const tail = t.length >= 19 ? t.slice(19) : "";
    const tzMatch = /^([Zz]|[+-]\d{2}:?\d{2})/.exec(tail.trim());
    if (tzMatch?.[1]) {
      const tz = tzMatch[1];
      if (tz === "Z" || tz === "z") return `D:${digits.slice(0, 14)}Z`;
      const sign = tz[0];
      const tzDigits = tz.slice(1).replaceAll(":", "");
      return `D:${digits.slice(0, 14)}${sign}${tzDigits.slice(0, 2)}'${tzDigits.slice(2, 4)}'`;
    }
    return `D:${digits.slice(0, 14)}Z`;
  }
  return t;
}

function statusToXfdf(status: AnnotationStatus): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function denormPoint(p: AnnotationPoint, geom: PageGeom): { x: number; y: number } {
  const [cx0, cy0, cx1, cy1] = geom.cropBox;
  const cw = cx1 - cx0;
  const ch = cy1 - cy0;
  if (geom.rotation === 90) return { x: cx0 + p.y * cw, y: cy0 + p.x * ch };
  if (geom.rotation === 180) return { x: cx1 - p.x * cw, y: cy0 + p.y * ch };
  if (geom.rotation === 270) return { x: cx1 - p.y * cw, y: cy1 - p.x * ch };
  return { x: cx0 + p.x * cw, y: cy1 - p.y * ch };
}

function denormRect(r: AnnotationRect, geom: PageGeom) {
  const p1 = denormPoint({ x: r.x, y: r.y }, geom);
  const p2 = denormPoint({ x: r.x + r.width, y: r.y + r.height }, geom);
  return {
    x1: Math.min(p1.x, p2.x),
    x2: Math.max(p1.x, p2.x),
    yBottom: Math.min(p1.y, p2.y),
    yTop: Math.max(p1.y, p2.y),
  };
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

function serializeRectangle(
  kind: Extract<Annotation["kind"], { type: "rectangle" }>,
  vw: number,
): string {
  const fill = kind.fill
    ? ` interior-color="${toHexRgb(kind.fill)}"${kind.fill.a < 255 ? ` interior-opacity="${(kind.fill.a / 255).toFixed(4)}"` : ""}`
    : "";
  return ` width="${widthToPdfPt(kind.strokeWidth, vw).toFixed(4)}"${fill} />\n`;
}

function serializeArrow(
  kind: Extract<Annotation["kind"], { type: "arrow" }>,
  geom: PageGeom,
): string {
  const s = denormPoint(kind.start, geom);
  const e = denormPoint(kind.end, geom);
  const hasExplicit = kind.head != null || kind.tail != null;
  const head = hasExplicit ? normalizeLineEnding(kind.head) : "None";
  const tail = hasExplicit ? normalizeLineEnding(kind.tail) : "OpenArrow";
  return ` start="${s.x.toFixed(4)},${s.y.toFixed(4)}" end="${e.x.toFixed(4)},${e.y.toFixed(4)}" head="${escapeXml(head)}" tail="${escapeXml(tail)}" width="${widthToPdfPt(kind.strokeWidth, geom.visualW).toFixed(4)}" />\n`;
}

function serializeBody(
  tag: string,
  color: Annotation["color"],
  kind: Annotation["kind"],
  geom: PageGeom,
): string {
  const vw = geom.visualW;
  switch (kind.type) {
    case "highlight":
    case "underline":
    case "strikeOut": {
      if (kind.quads.length === 0) return " />\n";
      const coords = kind.quads
        .map((q) => {
          const d = denormRect(q, geom);
          return `${d.x1.toFixed(4)},${d.yTop.toFixed(4)},${d.x2.toFixed(4)},${d.yTop.toFixed(4)},${d.x1.toFixed(4)},${d.yBottom.toFixed(4)},${d.x2.toFixed(4)},${d.yBottom.toFixed(4)}`;
        })
        .join(",");
      return ` coords="${coords}" />\n`;
    }
    case "rectangle":
      return serializeRectangle(kind, vw);
    case "cloud":
      return ` style="cloudy" width="${widthToPdfPt(kind.strokeWidth, vw).toFixed(4)}" />\n`;
    case "arrow":
      return serializeArrow(kind, geom);
    case "polygon": {
      const verts = kind.vertices
        .map((v) => {
          const p = denormPoint(v, geom);
          return `${p.x.toFixed(4)},${p.y.toFixed(4)}`;
        })
        .join(";");
      return ` width="${widthToPdfPt(kind.strokeWidth, vw).toFixed(4)}"><vertices>${verts}</vertices></${tag}>\n`;
    }
    case "ink": {
      const gestures = kind.strokes
        .map(
          (s) =>
            `<gesture>${s
              .map((pt) => {
                const p = denormPoint(pt, geom);
                return `${p.x.toFixed(4)},${p.y.toFixed(4)}`;
              })
              .join(";")}</gesture>`,
        )
        .join("");
      return ` width="${widthToPdfPt(kind.strokeWidth, vw).toFixed(4)}"><inklist>${gestures}</inklist></${tag}>\n`;
    }
    case "freeText": {
      const da = escapeXml(formatDefaultAppearance(color, kind.fontSize));
      const ds = escapeXml(formatDefaultStyle(color, kind.fontSize));
      return ` fontsize="${kind.fontSize.toFixed(2)}" defaultappearance="${da}" defaultstyle="${ds}"><contents>${escapeXml(kind.text)}</contents></${tag}>\n`;
    }
    case "callout": {
      const a = denormPoint(kind.anchor, geom);
      const k = denormPoint(kind.knee, geom);
      return ` intent="FreeTextCallout" callout="${a.x.toFixed(4)},${a.y.toFixed(4)},${k.x.toFixed(4)},${k.y.toFixed(4)}"><contents>${escapeXml(kind.text)}</contents></${tag}>\n`;
    }
    case "note":
      return `><contents>${escapeXml(kind.contents)}</contents></${tag}>\n`;
    case "redact":
      return kind.overlayText
        ? `><contents>${escapeXml(kind.overlayText)}</contents></${tag}>\n`
        : " />\n";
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

/** Adds a shape's note as its last child element. */
function withShapeNote(tag: string, body: string, annotation: Annotation): string {
  const note = shapeNote(annotation);
  if (note === null) return body;
  const child = `<contents>${escapeXml(note)}</contents></${tag}>`;
  const closing = `</${tag}>`;
  return body.endsWith(closing)
    ? `${body.slice(0, -closing.length)}${child}`
    : `${body.replace(/\s*\/>$/, ">")}${child}`;
}

/**
 * Serializes annotations to ISO XFDF XML with PDF bottom-left point coordinates,
 * honoring page `/CropBox`, `/Rotate`, timezone offsets, redact overlay text, and
 * point-unit stroke widths (#516, #518, #1021, #1029, #1032).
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
    const geom = getPageGeom(pages, a.pageIndex);
    const tag = tagForKind(a.kind);
    const d = denormRect(a.rect, geom);
    let attrs = `page="${a.pageIndex}" name="${escapeXml(a.id)}" rect="${d.x1.toFixed(4)},${d.yBottom.toFixed(4)},${d.x2.toFixed(4)},${d.yTop.toFixed(4)}" color="${toHexRgb(a.color)}" opacity="${(a.color.a / 255).toFixed(2)}"`;
    if (a.author) attrs += ` title="${escapeXml(a.author)}"`;
    if (a.createdAt?.trim()) {
      const ts = escapeXml(formatXfdfDate(a.createdAt));
      attrs += ` creationdate="${ts}" date="${ts}"`;
    }
    if (a.inReplyTo) attrs += ` inreplyto="${escapeXml(a.inReplyTo)}"`;
    if (a.status) attrs += ` state="${statusToXfdf(a.status)}"`;
    const body = serializeBody(tag, a.color, a.kind, geom).trimEnd();
    lines.push(`    <${tag} ${attrs}${withShapeNote(tag, body, a)}`);
  }
  lines.push("  </annots>", "</xfdf>", "");
  return lines.join("\n");
}
