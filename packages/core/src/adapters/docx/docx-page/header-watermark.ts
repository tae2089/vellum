import { getXmlAttr, matchTagBlocks } from "../docx-xml.js";

export interface DocxWatermark {
  text: string;
  angleDeg: number;
  color: string;
  opacity: number;
}

function parseVmlOpacity(xml: string): number {
  const raw = getXmlAttr(/<v:fill\b[^>]*>/i.exec(xml)?.[0] ?? "", "opacity");
  if (!raw) return 0.22;
  if (raw.endsWith("%")) {
    const pct = Number.parseFloat(raw.slice(0, -1));
    return Number.isFinite(pct) ? Math.max(0, Math.min(1, pct / 100)) : 0.22;
  }
  if (raw.endsWith("f")) {
    const fixed = Number.parseFloat(raw.slice(0, -1));
    return Number.isFinite(fixed) ? Math.max(0, Math.min(1, fixed / 65536)) : 0.22;
  }
  const num = Number.parseFloat(raw);
  return Number.isFinite(num) ? Math.max(0, Math.min(1, num)) : 0.22;
}

function parseWatermarkShape(header: string, body: string): DocxWatermark | undefined {
  const tp = /<v:textpath\b[^>]*>/i.exec(body)?.[0];
  if (!tp) return undefined;
  const text = (getXmlAttr(tp, "string") ?? "").trim();
  if (!text) return undefined;
  const style = getXmlAttr(header, "style") ?? "";
  const rotRaw = /rotation\s*:\s*(-?\d+(?:\.\d+)?)/i.exec(style)?.[1];
  const parsedRot = rotRaw ? Number.parseFloat(rotRaw) : -45;
  const angleDeg = !Number.isFinite(parsedRot)
    ? -45
    : parsedRot > 180
      ? parsedRot - 360
      : parsedRot;
  const rawColor = (getXmlAttr(header, "fillcolor") ?? "#94a3b8").trim();
  const color = /^#?[0-9a-f]{3,6}$/i.test(rawColor)
    ? rawColor.startsWith("#")
      ? rawColor
      : `#${rawColor}`
    : "#94a3b8";
  return { text, angleDeg, color, opacity: parseVmlOpacity(body) };
}

/** Extracts a VML `<v:textpath>` text watermark from a header XML part (#1703). */
export function extractHeaderWatermark(xml: string): DocxWatermark | undefined {
  for (const shape of matchTagBlocks(xml, "v:shape")) {
    const wm = parseWatermarkShape(shape.header, shape.body);
    if (wm) return wm;
  }
  return undefined;
}
