import { attachChartUserShapes } from "../adapters/office-chart/extras/index.js";
import { parseOoxmlChartXml } from "../adapters/office-charts-omml.js";

const textDecoder = new TextDecoder();

export type DecodedPptxEnvelope =
  | { ok: true; presentation: Record<string, unknown> }
  | { ok: false; code: string; message: string };

interface RawChartRef {
  x: number;
  y: number;
  width: number;
  height: number;
  chartXml?: string;
  chartPath?: string;
  userShapesXml?: string;
  userShapesImages?: Record<string, string>;
  omittedUserShapes?: boolean;
  chart?: unknown;
}

function hydrateChartRef(raw: RawChartRef, warnings: Set<string>): Record<string, unknown> {
  if (raw.chartXml === undefined) return raw as unknown as Record<string, unknown>;
  let chart = parseOoxmlChartXml(raw.chartXml);
  if (chart.unsupportedType === "limitExceeded" && raw.chartPath) {
    warnings.add(`Skipped oversized chart (${raw.chartPath}): exceeds limit.`);
  }
  if (raw.userShapesXml) {
    const imgs = raw.userShapesImages ? new Map(Object.entries(raw.userShapesImages)) : undefined;
    chart = attachChartUserShapes(chart, raw.userShapesXml, imgs);
  } else if (raw.omittedUserShapes) {
    const omitted = [...(chart.omittedFeatures ?? [])];
    if (!omitted.includes("user shapes")) omitted.push("user shapes");
    chart = { ...chart, omittedFeatures: omitted };
  }
  return {
    x: raw.x,
    y: raw.y,
    width: raw.width,
    height: raw.height,
    chart,
  };
}

function readMediaMap(bytes: Uint8Array, view: DataView, start: number): Map<string, Uint8Array> {
  const media = new Map<string, Uint8Array>();
  if (start + 4 > bytes.byteLength) return media;
  const count = view.getUint32(start, true);
  let cursor = start + 4;
  for (let i = 0; i < count && cursor + 4 <= bytes.byteLength; i++) {
    const pathLen = view.getUint32(cursor, true);
    cursor += 4;
    if (cursor + pathLen + 4 > bytes.byteLength) break;
    const path = textDecoder.decode(bytes.subarray(cursor, cursor + pathLen));
    cursor += pathLen;
    const dataLen = view.getUint32(cursor, true);
    cursor += 4;
    if (cursor + dataLen > bytes.byteLength) break;
    media.set(path, bytes.slice(cursor, cursor + dataLen));
    cursor += dataLen;
  }
  return media;
}

function hydrateSlideCharts(presentation: Record<string, unknown>): void {
  const slides = presentation.slides as Array<{
    charts?: RawChartRef[];
    elements?: Array<{ kind: string; item: RawChartRef }>;
  }>;
  if (!Array.isArray(slides)) return;
  const warnings = new Set<string>(
    Array.isArray(presentation.warnings) ? (presentation.warnings as string[]) : [],
  );
  for (const slide of slides) {
    if (Array.isArray(slide.charts)) {
      slide.charts = slide.charts.map((c) =>
        hydrateChartRef(c, warnings),
      ) as unknown as RawChartRef[];
    }
    if (!Array.isArray(slide.elements)) continue;
    for (const el of slide.elements) {
      if (el.kind === "chart" && el.item?.chartXml !== undefined) {
        el.item = hydrateChartRef(el.item, warnings) as unknown as RawChartRef;
      }
    }
  }
  if (warnings.size > 0) {
    presentation.warnings = [...warnings];
  }
}

/**
 * Decodes a `VPW1` binary frame produced by `_vellum_rs_parse_pptx_archive_bin`:
 * `b"VPW1" + u32 metaLen + UTF-8 JSON envelope + u32 mediaCount + [u32 pathLen, path, u32 dataLen, data]...`
 */
export function decodePptxArchiveBinary(bytes: Uint8Array): DecodedPptxEnvelope | null {
  if (bytes.byteLength < 8) return null;
  if (bytes[0] !== 0x56 || bytes[1] !== 0x50 || bytes[2] !== 0x57 || bytes[3] !== 0x31) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const metaLen = view.getUint32(4, true);
  const metaEnd = 8 + metaLen;
  if (metaEnd > bytes.byteLength) return null;

  const env = JSON.parse(textDecoder.decode(bytes.subarray(8, metaEnd))) as DecodedPptxEnvelope;
  if (!env.ok) return env;
  env.presentation.media = readMediaMap(bytes, view, metaEnd);
  hydrateSlideCharts(env.presentation);
  return env;
}
