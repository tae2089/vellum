import { formatClassicXref, readPdfForRewrite, xrefReference } from "../pdf-classic-xref.js";
import { concatBytes } from "../pdf-crypto.js";
import { scanPdfDictEntries, stripBalancedPdfDictEntry } from "../pdf-dict-strip.js";
import { splitObjectStream } from "../pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";
import { filterReachableSanitizedObjects } from "../pdf-sanitize-verify.js";
import { decodeContentStreamBytes } from "./pdf-type3-stream-tokenizer.js";
import {
  canScrubPagesTreeViaRustWasm,
  scrubPagesTreeResourcesViaRustWasm,
} from "./pdf-type3-wasm-bridge.js";
import type { PdfiumModule, VellumCoreModule } from "./pdfium-types.js";

const PDF_HEADER = encodeRawLatin1("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");
const docsNeedingPagesResScrub = new WeakMap<
  PdfiumModule,
  Map<number, VellumCoreModule | undefined>
>();

export interface CMapEntry {
  code: number;
  hexSrc: string;
  hexDst: string;
}

const parseRefNum = (raw: string | undefined): number | null => {
  const m = /^(\d+)\s+\d+\s+R$/.exec(raw?.trim() ?? "");
  return m?.[1] ? Number.parseInt(m[1], 10) : null;
};

const getDictValue = (dict: string, key: string): string | undefined => {
  const e = scanPdfDictEntries(dict).find((entry) => entry.decodedKey === key);
  return e ? dict.slice(e.valueStart, e.valueEnd).trim() : undefined;
};

function resolveContentRefs(val: string, objMap: ReadonlyMap<number, string>): number[] | null {
  if (val.startsWith("[")) {
    return [...val.matchAll(/(\d+)\s+\d+\s+R\b/g)].map((m) => Number.parseInt(m[1], 10));
  }
  const single = parseRefNum(val);
  if (single === null) return null;
  const target = objMap.get(single) ?? "";
  if (target.trim().startsWith("[")) {
    return [...target.matchAll(/(\d+)\s+\d+\s+R\b/g)].map((m) => Number.parseInt(m[1], 10));
  }
  return [single];
}

/** Concatenates and decodes all `/Contents` streams for a page dictionary. */
export function resolvePageStreamBytes(
  dictBody: string,
  objMap: ReadonlyMap<number, string>,
  rawObjMap: ReadonlyMap<number, Uint8Array>,
): Uint8Array | null {
  const val = getDictValue(dictBody, "/Contents");
  if (!val) return new Uint8Array(0);
  const refs = resolveContentRefs(val, objMap);
  if (!refs) return null;
  const chunks: Uint8Array[] = [];
  for (const id of refs) {
    const body = rawObjMap.get(id);
    const sp = body ? splitObjectStream(body) : null;
    if (!body || !sp) return null;
    const dec = decodeContentStreamBytes(
      body.subarray(sp.dataStart, sp.dataEnd),
      decodeRawLatin1(body.subarray(0, sp.dictEnd)),
    );
    if (!dec) return null;
    chunks.push(dec, encodeRawLatin1("\n"));
  }
  return concatBytes(chunks);
}

function parseBfRange(toks: readonly string[], startIdx: number, out: CMapEntry[]): number {
  let i = startIdx;
  while (i + 2 < toks.length && !toks[i].startsWith("end")) {
    const sHex = toks[i++];
    const eHex = toks[i++];
    const start = Number.parseInt(sHex, 16);
    const end = Number.parseInt(eHex, 16);
    const target = toks[i++];
    if (target === "[") {
      for (let c = start; c <= end && i < toks.length && toks[i] !== "]"; c++) {
        out.push({
          code: c,
          hexSrc: c.toString(16).toUpperCase().padStart(sHex.length, "0"),
          hexDst: toks[i++],
        });
      }
      if (toks[i] === "]") i++;
    } else {
      const base = Number.parseInt(target, 16);
      for (let c = start; c <= end; c++) {
        out.push({
          code: c,
          hexSrc: c.toString(16).toUpperCase().padStart(sHex.length, "0"),
          hexDst: (base + (c - start)).toString(16).toUpperCase().padStart(target.length, "0"),
        });
      }
    }
  }
  return i;
}

export function expandCMapEntries(text: string): CMapEntry[] {
  const entries: CMapEntry[] = [];
  const toks = [
    ...text.matchAll(/%[^\r\n]*|<[\da-fA-F\s]+>|\[|\]|\b(?:begin|end)bf(?:char|range)\b/g),
  ]
    .map((m) => m[0])
    .filter((t) => t[0] !== "%")
    .map((t) => (t[0] === "<" ? t.slice(1, -1).replace(/\s/g, "").toUpperCase() : t));
  let i = 0;
  while (i < toks.length) {
    const kw = toks[i++];
    if (kw === "beginbfchar") {
      while (i + 1 < toks.length && !toks[i].startsWith("end")) {
        const src = toks[i++];
        const dst = toks[i++];
        entries.push({ code: Number.parseInt(src, 16), hexSrc: src, hexDst: dst });
      }
    } else if (kw === "beginbfrange") {
      i = parseBfRange(toks, i, entries);
    }
  }
  return entries;
}

export function buildPrunedCMap(
  entries: ReadonlyArray<{ hexSrc: string; hexDst: string }>,
  codeBytes: 1 | 2,
): string {
  const lines = [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def",
    "/CMapType 2 def",
    "1 begincodespacerange",
    `<${codeBytes === 2 ? "0000" : "00"}> <${codeBytes === 2 ? "FFFF" : "FF"}>`,
    "endcodespacerange",
  ];
  for (let i = 0; i < entries.length; i += 100) {
    const chunk = entries.slice(i, i + 100);
    lines.push(
      `${chunk.length} beginbfchar`,
      ...chunk.map((e) => `<${e.hexSrc}> <${e.hexDst}>`),
      "endbfchar",
    );
  }
  lines.push("endcmap", "CMapName currentdict /CMap defineresource pop", "end", "end");
  return lines.join("\n");
}

/** Drops unreachable objects and serializes a clean classic-xref PDF byte buffer. */
export function rebuildReachableClassicPdf(
  rawObjMap: ReadonlyMap<number, Uint8Array>,
  rootObjNum: number,
  infoObjNum: number,
): Uint8Array {
  const entries = [...rawObjMap.entries()].map(([objectNumber, bodyBytes]) => {
    const sp = splitObjectStream(bodyBytes);
    return {
      objectNumber,
      generationNumber: 0,
      dict: decodeRawLatin1(sp ? bodyBytes.subarray(0, sp.dictEnd) : bodyBytes),
      streamData: sp ? bodyBytes.subarray(sp.dataStart, sp.dataEnd) : null,
    };
  });
  const roots = infoObjNum > 0 ? [rootObjNum, infoObjNum] : [rootObjNum];
  const reachable = filterReachableSanitizedObjects(entries, roots);
  const chunks: Uint8Array[] = [PDF_HEADER];
  const offsets = new Map<number, number>();
  const generations = new Map<number, number>();
  let cursor = PDF_HEADER.byteLength;
  let maxId = rootObjNum;
  for (const e of reachable) {
    maxId = Math.max(maxId, e.objectNumber);
    offsets.set(e.objectNumber, cursor);
    generations.set(e.objectNumber, 0);
    const dict =
      e.streamData !== null
        ? stripBalancedPdfDictEntry(e.dict, "/Length").text.replace(
            />>\s*$/,
            ` /Length ${e.streamData.byteLength} >>`,
          )
        : e.dict;
    const head = encodeRawLatin1(`${e.objectNumber} 0 obj\n${dict}`);
    if (e.streamData === null) {
      const tail = encodeRawLatin1("\nendobj\n");
      chunks.push(head, tail);
      cursor += head.byteLength + tail.byteLength;
    } else {
      const sHead = encodeRawLatin1("\nstream\n");
      const sTail = encodeRawLatin1("\nendstream\nendobj\n");
      chunks.push(head, sHead, e.streamData, sTail);
      cursor += head.byteLength + sHead.byteLength + e.streamData.byteLength + sTail.byteLength;
    }
  }
  const xref = formatClassicXref(offsets, generations);
  const infoPart = infoObjNum > 0 ? ` /Info ${xrefReference(infoObjNum, generations)}` : "";
  chunks.push(
    encodeRawLatin1(
      `${xref}trailer\n<< /Size ${maxId + 1} /Root ${xrefReference(rootObjNum, generations)}${infoPart} >>\nstartxref\n${cursor}\n%%EOF\n`,
    ),
  );
  return concatBytes(chunks);
}

export function markDocNeedsPagesResourceScrub(
  pdfium: PdfiumModule,
  docHandle: number,
  core?: VellumCoreModule,
): void {
  let map = docsNeedingPagesResScrub.get(pdfium);
  if (!map) {
    map = new Map();
    docsNeedingPagesResScrub.set(pdfium, map);
  }
  map.set(docHandle, core);
}

function hasAllPagesMaterializedResources(objMap: ReadonlyMap<number, string>): boolean {
  let hasPagesRes = false;
  for (const dict of objMap.values()) {
    const hasRes = getDictValue(dict, "/Resources") !== undefined;
    if (/\/Type\s*\/Pages\b/.test(dict) && hasRes) hasPagesRes = true;
    else if (/\/Type\s*\/Page\b/.test(dict) && !hasRes) return false;
  }
  return hasPagesRes;
}

function scrubPagesResourcesTs(rawBuffer: ArrayBuffer): ArrayBuffer {
  const source = readPdfForRewrite(new Uint8Array(rawBuffer));
  if (source.fields.has("Encrypt")) return rawBuffer;
  const rootObjNum = Number.parseInt(source.fields.get("Root") ?? "0", 10);
  const infoObjNum = Number.parseInt(source.fields.get("Info") ?? "0", 10) || 0;
  if (!rootObjNum) return rawBuffer;
  const objMap = new Map<number, string>();
  const rawObjMap = new Map<number, Uint8Array>();
  for (const o of source.objects) {
    rawObjMap.set(o.objectNumber, o.bodyBytes);
    const sp = splitObjectStream(o.bodyBytes);
    objMap.set(
      o.objectNumber,
      decodeRawLatin1(sp ? o.bodyBytes.subarray(0, sp.dictEnd) : o.bodyBytes),
    );
  }
  if (!hasAllPagesMaterializedResources(objMap)) return rawBuffer;
  for (const [id, dict] of objMap.entries()) {
    if (/\/Type\s*\/Pages\b/.test(dict) && getDictValue(dict, "/Resources") !== undefined) {
      rawObjMap.set(id, encodeRawLatin1(stripBalancedPdfDictEntry(dict, "/Resources").text));
    }
  }
  const cleaned = rebuildReachableClassicPdf(rawObjMap, rootObjNum, infoObjNum);
  return cleaned.buffer.slice(
    cleaned.byteOffset,
    cleaned.byteOffset + cleaned.byteLength,
  ) as ArrayBuffer;
}

/** Strips stale `/Type /Pages /Resources` retained by PDFium after importing rewritten pages (#3946). */
export function maybeScrubSavedPagesResources(
  pdfium: PdfiumModule,
  docHandle: number,
  rawBuffer: ArrayBuffer,
): ArrayBuffer {
  const map = docsNeedingPagesResScrub.get(pdfium);
  if (!map?.has(docHandle)) return rawBuffer;
  const core = map.get(docHandle);
  if (core && canScrubPagesTreeViaRustWasm(core)) {
    const cleaned = scrubPagesTreeResourcesViaRustWasm(core, new Uint8Array(rawBuffer));
    return cleaned
      ? (cleaned.buffer.slice(
          cleaned.byteOffset,
          cleaned.byteOffset + cleaned.byteLength,
        ) as ArrayBuffer)
      : rawBuffer;
  }
  try {
    return scrubPagesResourcesTs(rawBuffer);
  } catch {
    return rawBuffer;
  }
}
