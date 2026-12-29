import { parseOoxmlChartXml } from "../adapters/office-charts-omml.js";
import type { OoxmlWasmExports } from "./office-wasm-bridge.js";
import { withWasmBuffers } from "./wasm-memory.js";

const textDecoder = new TextDecoder();

export interface WasmDocxArchiveOptions {
  maxRuns?: number;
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
  if (parseBin && freeBytes) {
    return withWasmBuffers(mod, ({ bytes: allocBytes, malloc, utf8 }) => {
      const bytesPtr = bytes.byteLength > 0 ? allocBytes(bytes, "docx-archive") : 0;
      const namePtr = utf8(fileName, "docx-file-name");
      const optsPtr = options ? utf8(JSON.stringify(options), "docx-options") : 0;
      const outLenPtr = malloc(4, "docx-bin-len");
      const outPtr = parseBin.call(mod, bytesPtr, bytes.byteLength, namePtr, optsPtr, outLenPtr);
      if (!outPtr) return null;
      const outLen = new DataView(
        mod.HEAPU8.buffer,
        mod.HEAPU8.byteOffset + outLenPtr,
        4,
      ).getUint32(0, true);
      try {
        return decodeDocxArchiveBinary(mod.HEAPU8.subarray(outPtr, outPtr + outLen));
      } finally {
        freeBytes.call(mod, outPtr, outLen);
      }
    });
  }
  const parse = mod._vellum_rs_parse_docx_archive;
  if (!parse) return null;
  return withWasmBuffers(mod, ({ bytes: allocBytes, utf8 }) => {
    const bytesPtr = bytes.byteLength > 0 ? allocBytes(bytes, "docx-archive") : 0;
    const namePtr = utf8(fileName, "docx-file-name");
    const optsPtr = options ? utf8(JSON.stringify(options), "docx-options") : 0;
    const outPtr = parse.call(mod, bytesPtr, bytes.byteLength, namePtr, optsPtr);
    if (!outPtr) return null;
    try {
      return JSON.parse(mod.UTF8ToString(outPtr)) as DecodedDocxEnvelope;
    } finally {
      mod._vellum_rs_free_string(outPtr);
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

function hydrateDocxCharts(document: Record<string, unknown>): void {
  const blocks = document.blocks as Array<{
    kind?: string;
    widthPt?: number;
    heightPt?: number;
    chartXml?: string;
  }>;
  if (!Array.isArray(blocks)) return;
  for (let i = 0; i < blocks.length; i++) {
    const blk = blocks[i];
    if (blk?.kind === "chart" && blk.chartXml !== undefined) {
      blocks[i] = {
        kind: "chart",
        widthPt: blk.widthPt,
        heightPt: blk.heightPt,
        chart: parseOoxmlChartXml(blk.chartXml),
      } as unknown as (typeof blocks)[number];
    }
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
  hydrateDocxCharts(env.document);
  return env;
}
