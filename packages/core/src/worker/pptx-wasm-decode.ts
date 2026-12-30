import { formatChartWarnings } from "../adapters/office-chart/chart-warnings.js";
import { attachChartUserShapes } from "../adapters/office-chart/extras/index.js";
import { resolveChartTheme } from "../adapters/office-chart/theme-fill.js";
import { type OoxmlChart, parseOoxmlChartXml } from "../adapters/office-charts-omml.js";
import { normalizeOfficeXml } from "../adapters/office-zip.js";
import { supportedShape } from "../adapters/pptx/pptx-extra-presets.js";
import { documentWarnings } from "../document-warnings.js";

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

function readChart(xml: string, raw: RawChartRef, warnings: Set<string>): OoxmlChart {
  let chart = parseOoxmlChartXml(normalizeOfficeXml(xml));
  for (const warning of formatChartWarnings(chart, raw.chartPath)) warnings.add(warning);
  if (raw.userShapesXml) {
    const imgs = raw.userShapesImages ? new Map(Object.entries(raw.userShapesImages)) : undefined;
    chart = attachChartUserShapes(chart, normalizeOfficeXml(raw.userShapesXml), imgs);
  } else if (raw.omittedUserShapes) {
    const omitted = [...(chart.omittedFeatures ?? [])];
    if (!omitted.includes("user shapes")) omitted.push("user shapes");
    chart = { ...chart, omittedFeatures: omitted };
  }
  return chart;
}

function slideChartHydrator(theme: ReadonlyMap<string, string>, warnings: Set<string>) {
  const parsedByPath = new Map<string, OoxmlChart>();
  return (raw: RawChartRef): RawChartRef => {
    if (raw.chartXml === undefined) return raw;
    const path = raw.chartPath;
    let chart = path ? parsedByPath.get(path) : undefined;
    if (!chart) {
      chart = resolveChartTheme(readChart(raw.chartXml, raw, warnings), theme);
      if (path) parsedByPath.set(path, chart);
    }
    const { x, y, width, height } = raw;
    return { x, y, width, height, chart };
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
    chartTheme?: Record<string, string>;
    charts?: RawChartRef[];
    images?: Array<{ shapeType?: string }>;
    textBoxes?: Array<{ shapeType?: string }>;
    elements?: Array<{ kind: string; item: RawChartRef }>;
  }>;
  if (!Array.isArray(slides)) return;
  const warnings = new Set<string>(
    Array.isArray(presentation.warnings) ? (presentation.warnings as string[]) : [],
  );
  for (const slide of slides) {
    const hydrate = slideChartHydrator(new Map(Object.entries(slide.chartTheme ?? {})), warnings);
    delete slide.chartTheme;
    if (Array.isArray(slide.charts)) slide.charts = slide.charts.map(hydrate);
    if (!Array.isArray(slide.elements)) continue;
    for (const el of slide.elements) {
      if (el.kind === "chart" && el.item) el.item = hydrate(el.item);
    }
  }
  if (
    slides.some(
      (slide) =>
        (slide.textBoxes ?? []).some((shape) => !supportedShape(shape.shapeType)) ||
        (slide.images ?? []).some((shape) => !supportedShape(shape.shapeType)),
    )
  ) {
    warnings.add(documentWarnings.pptxPreset);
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
