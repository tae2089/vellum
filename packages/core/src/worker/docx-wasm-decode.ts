import { fitGroup } from "../adapters/docx/docx-page/shape-group.js";
import { fittedHeight } from "../adapters/docx/docx-page/textbox.js";
import type { DocxRun } from "../adapters/docx/docx-types.js";
import { formatChartWarnings } from "../adapters/office-chart/chart-warnings.js";
import { type OoxmlChart, parseOoxmlChartXml } from "../adapters/office-charts-omml.js";
import { hydrateDocxRun } from "./docx-wasm-tokens.js";
import type { OoxmlWasmExports } from "./office-wasm-bridge.js";
import { withWasmBuffers } from "./wasm-memory.js";

const textDecoder = new TextDecoder();

export interface WasmDocxArchiveOptions {
  maxRuns?: number;
  deferMedia?: boolean;
}

export type DecodedDocxEnvelope =
  { ok: true; document: Record<string, unknown> } | { ok: false; code: string; message: string };

export function parseDocxArchiveWithWasm(
  bytes: Uint8Array,
  fileName: string,
  options: WasmDocxArchiveOptions | undefined,
  mod: OoxmlWasmExports | null,
): DecodedDocxEnvelope | null {
  if (!mod) return null;
  const parseBin = mod._vellum_rs_parse_docx_archive_bin;
  const freeBytes = mod._vellum_rs_free_bytes;
  if (!parseBin || !freeBytes) return null;
  return withWasmBuffers(mod, ({ bytes: allocBytes, malloc, utf8 }) => {
    const bytesPtr = bytes.byteLength > 0 ? allocBytes(bytes, "docx-archive") : 0;
    const namePtr = utf8(fileName, "docx-file-name");
    const optsPtr = options ? utf8(JSON.stringify(options), "docx-options") : 0;
    const outLenPtr = malloc(4, "docx-bin-len");
    const outPtr = parseBin.call(mod, bytesPtr, bytes.byteLength, namePtr, optsPtr, outLenPtr);
    if (!outPtr) return null;
    const outLen = new DataView(mod.HEAPU8.buffer, mod.HEAPU8.byteOffset + outLenPtr, 4).getUint32(
      0,
      true,
    );
    try {
      return decodeDocxArchiveBinary(mod.HEAPU8.subarray(outPtr, outPtr + outLen));
    } finally {
      freeBytes.call(mod, outPtr, outLen);
    }
  });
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

interface RawChart {
  kind?: string;
  chartXml?: string;
  chartPath?: string;
  chart?: OoxmlChart;
}

/** Reads the chart XML of every chart, also those in table cells. */
function readCharts(node: unknown, warnings: Set<string>): void {
  if (!node || typeof node !== "object" || ArrayBuffer.isView(node) || node instanceof Map) return;
  const raw = node as RawChart;
  if (raw.kind === "chart" && raw.chartXml !== undefined) {
    raw.chart = parseOoxmlChartXml(raw.chartXml);
    for (const warning of formatChartWarnings(raw.chart, raw.chartPath)) warnings.add(warning);
    delete raw.chartXml;
    delete raw.chartPath;
    return;
  }
  for (const value of Array.isArray(node) ? node : Object.values(node)) readCharts(value, warnings);
}

function hydrateDocxCharts(document: Record<string, unknown>): void {
  const warnings = new Set<string>(
    Array.isArray(document.warnings) ? (document.warnings as string[]) : [],
  );
  readCharts(document.blocks, warnings);
  if (warnings.size > 0) document.warnings = [...warnings];
}

/** Finishes the runs of the whole model, and drops those that turned out to show nothing. */
function hydrateDocxRuns(node: unknown): void {
  if (!node || typeof node !== "object" || ArrayBuffer.isView(node) || node instanceof Map) return;
  const { runs } = node as { runs?: DocxRun[] };
  if (Array.isArray(runs)) {
    for (const run of runs) hydrateDocxRun(run);
    (node as { runs: DocxRun[] }).runs = runs.filter(
      (run) => run.text || run.style.inline || run.footnoteRefId || run.endnoteRefId,
    );
  }
  for (const value of Array.isArray(node) ? node : Object.values(node)) hydrateDocxRuns(value);
}

function hydrateDocxShapes(node: unknown): void {
  if (!node || typeof node !== "object" || ArrayBuffer.isView(node)) return;
  if (Array.isArray(node)) {
    for (const item of node) hydrateDocxShapes(item);
    return;
  }
  const obj = node as {
    kind?: string;
    widthPt?: number;
    heightPt?: number;
    textbox?: { autoFit?: boolean; paragraphs?: unknown[]; tables?: unknown[] };
    members?: Array<{ shape?: unknown }>;
  };
  if (obj.kind === "shape" && obj.textbox?.autoFit) {
    obj.heightPt = fittedHeight(
      obj.textbox as Parameters<typeof fittedHeight>[0],
      obj.widthPt ?? 0,
      obj.heightPt ?? 0,
    );
  }
  if (obj.kind === "shape" && Array.isArray(obj.members)) {
    for (const m of obj.members) hydrateDocxShapes(m.shape);
    fitGroup(obj as Parameters<typeof fitGroup>[0]);
  }
  for (const [k, v] of Object.entries(obj)) {
    if (k !== "media" && v && typeof v === "object") hydrateDocxShapes(v);
  }
}

/**
 * Decodes a `VDW1` binary frame produced by `_vellum_rs_parse_docx_archive_bin`:
 * `b"VDW1" + u32 metaLen + UTF-8 JSON envelope (+ optional trailing media bytes)`.
 */
export function decodeDocxArchiveBinary(bytes: Uint8Array): DecodedDocxEnvelope | null {
  if (bytes.byteLength < 8) return null;
  if (bytes[0] !== 0x56 || bytes[1] !== 0x44 || bytes[2] !== 0x57 || bytes[3] !== 0x31) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const metaLen = view.getUint32(4, true);
  const metaEnd = 8 + metaLen;
  if (metaEnd > bytes.byteLength) return null;

  const env = JSON.parse(textDecoder.decode(bytes.subarray(8, metaEnd))) as DecodedDocxEnvelope;
  if (!env.ok) return env;
  env.document.media = readMediaMap(bytes, view, metaEnd);
  hydrateDocxRuns(env.document);
  hydrateDocxCharts(env.document);
  hydrateDocxShapes(env.document.blocks);
  return env;
}
