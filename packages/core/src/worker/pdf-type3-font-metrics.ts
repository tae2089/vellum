import { scanPdfDictEntries } from "../pdf-dict-strip.js";
import { splitObjectStream } from "../pdf-object-parser.js";
import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import {
  decodeContentStreamBytes,
  decodePdfName,
  serializeHexString,
  tokenizeContentStream,
} from "./pdf-type3-stream-tokenizer.js";
import type { PdfBox } from "./pdfium-redaction.js";
import { type Matrix6, multiplyMatrices, transformPdfBox } from "./pdfium-redaction-geometry.js";

export interface FontMetrics {
  objNum: number;
  subtype: "Type3" | "Type1" | "MMType1" | "TrueType" | "Type0";
  codeBytes: 1 | 2;
  fontMatrix: Matrix6;
  defaultBBox: PdfBox;
  widths: Map<number, number>;
  defaultWidth: number;
  codeToGlyphName?: Map<number, string>;
  glyphBoxes?: Map<string, PdfBox>;
}

export interface ResolvedResources {
  fonts: Map<string, number>;
  xObjects: Map<string, number>;
  properties: Map<string, number>;
  rawDict: string;
}

function getDictEntryValue(dict: string, key: string): string | undefined {
  for (const e of scanPdfDictEntries(dict)) {
    if (e.decodedKey === key) return dict.slice(e.valueStart, e.valueEnd).trim();
  }
  return undefined;
}

function parseRefNum(raw: string | undefined): number | null {
  const m = /^(\d+)\s+\d+\s+R$/.exec(raw?.trim() ?? "");
  return m?.[1] ? Number.parseInt(m[1], 10) : null;
}

function resolveDictText(raw: string | undefined, objMap: ReadonlyMap<number, string>): string {
  if (!raw) return "";
  const ref = parseRefNum(raw);
  return ref !== null ? (objMap.get(ref) ?? "") : raw;
}

function parseRefMap(
  raw: string | undefined,
  objMap: ReadonlyMap<number, string>,
): Map<string, number> {
  const out = new Map<string, number>();
  const dict = resolveDictText(raw, objMap);
  if (!dict.startsWith("<<")) return out;
  for (const e of scanPdfDictEntries(dict)) {
    const ref = parseRefNum(dict.slice(e.valueStart, e.valueEnd));
    if (ref !== null) out.set(decodePdfName(e.decodedKey), ref);
  }
  return out;
}

/** Resolves effective `/Resources` merging inherited parent entries with own entries. */
export function resolveEffectiveResources(
  dictBody: string,
  objMap: ReadonlyMap<number, string>,
  parent?: ResolvedResources,
): ResolvedResources {
  const ownRaw = getDictEntryValue(dictBody, "/Resources");
  const resDict = ownRaw ? resolveDictText(ownRaw, objMap) : "";
  const fonts = new Map(parent?.fonts);
  const xObjects = new Map(parent?.xObjects);
  const properties = new Map(parent?.properties);
  if (resDict.startsWith("<<")) {
    for (const [k, v] of parseRefMap(getDictEntryValue(resDict, "/Font"), objMap)) fonts.set(k, v);
    for (const [k, v] of parseRefMap(getDictEntryValue(resDict, "/XObject"), objMap)) {
      xObjects.set(k, v);
    }
    for (const [k, v] of parseRefMap(getDictEntryValue(resDict, "/Properties"), objMap)) {
      properties.set(k, v);
    }
  }
  return { fonts, xObjects, properties, rawDict: resDict || parent?.rawDict || "" };
}

function parseNumberArray(raw: string | undefined, objMap: ReadonlyMap<number, string>): number[] {
  const text = resolveDictText(raw, objMap).trim();
  if (!text.startsWith("[")) return [];
  const nums = text.slice(1, text.lastIndexOf("]")).match(/[+-]?(?:\d+\.?\d*|\.\d+)/g) ?? [];
  return nums.map(Number).filter(Number.isFinite);
}

function parseBoxArray(
  raw: string | undefined,
  objMap: ReadonlyMap<number, string>,
  fallback: PdfBox,
): PdfBox {
  const nums = parseNumberArray(raw, objMap);
  if (nums.length !== 4) return fallback;
  return {
    left: Math.min(nums[0] ?? 0, nums[2] ?? 0),
    bottom: Math.min(nums[1] ?? 0, nums[3] ?? 0),
    right: Math.max(nums[0] ?? 0, nums[2] ?? 0),
    top: Math.max(nums[1] ?? 0, nums[3] ?? 0),
  };
}

function parseEncodingDiffs(
  fontDict: string,
  objMap: ReadonlyMap<number, string>,
): Map<number, string> {
  const out = new Map<number, string>();
  const encDict = resolveDictText(getDictEntryValue(fontDict, "/Encoding"), objMap);
  if (!encDict.startsWith("<<")) return out;
  const diffsRaw = resolveDictText(getDictEntryValue(encDict, "/Differences"), objMap);
  if (!diffsRaw.startsWith("[")) return out;
  const inner = diffsRaw.slice(1, diffsRaw.lastIndexOf("]"));
  let code = 0;
  for (const m of inner.matchAll(/(\d+)|(\/[^\s/<>[\]()%]+)/g)) {
    if (m[1]) code = Number.parseInt(m[1], 10);
    else if (m[2]) out.set(code++, decodePdfName(m[2].slice(1)));
  }
  return out;
}

function computeCharProcBBox(
  bodyBytes: Uint8Array,
  fallback: PdfBox,
): { bbox: PdfBox; width?: number } {
  const sp = splitObjectStream(bodyBytes);
  if (!sp) return { bbox: fallback };
  const dict = decodeRawLatin1(bodyBytes.subarray(0, sp.dictEnd));
  const raw = decodeContentStreamBytes(bodyBytes.subarray(sp.dataStart, sp.dataEnd), dict);
  if (!raw) return { bbox: fallback };
  const tokens = tokenizeContentStream(raw);
  if (!tokens) return { bbox: fallback };
  const nums: number[] = [];
  for (const tok of tokens) {
    if (tok.kind === "number") {
      nums.push(tok.value);
      continue;
    }
    if (tok.kind === "op" && tok.raw === "d1" && nums.length >= 6) {
      const [wx, , llx, lly, urx, ury] = nums.slice(-6);
      const hasArea = urx !== llx || ury !== lly;
      return {
        width: wx,
        bbox: hasArea
          ? {
              left: Math.min(llx, urx),
              bottom: Math.min(lly, ury),
              right: Math.max(llx, urx),
              top: Math.max(lly, ury),
            }
          : fallback,
      };
    }
    if (tok.kind === "op" && tok.raw === "d0" && nums.length >= 2) {
      return { width: nums[nums.length - 2], bbox: fallback };
    }
    if (tok.kind === "op") nums.length = 0;
  }
  return { bbox: fallback };
}

function parseType3Metrics(
  objNum: number,
  dict: string,
  objMap: ReadonlyMap<number, string>,
  rawObjMap: ReadonlyMap<number, Uint8Array>,
): FontMetrics {
  const matNums = parseNumberArray(getDictEntryValue(dict, "/FontMatrix"), objMap);
  const fontMatrix: Matrix6 =
    matNums.length === 6
      ? [matNums[0], matNums[1], matNums[2], matNums[3], matNums[4], matNums[5]]
      : [0.001, 0, 0, 0.001, 0, 0];
  const defaultBBox = parseBoxArray(getDictEntryValue(dict, "/FontBBox"), objMap, {
    left: 0,
    bottom: 0,
    right: 1000,
    top: 1000,
  });
  const firstChar = Number.parseInt(getDictEntryValue(dict, "/FirstChar") ?? "0", 10) || 0;
  const widthArr = parseNumberArray(getDictEntryValue(dict, "/Widths"), objMap);
  const widths = new Map<number, number>();
  widthArr.forEach((w, i) => {
    widths.set(firstChar + i, w);
  });
  const codeToGlyphName = parseEncodingDiffs(dict, objMap);
  const glyphBoxes = new Map<string, PdfBox>();
  const charProcsDict = resolveDictText(getDictEntryValue(dict, "/CharProcs"), objMap);
  if (charProcsDict.startsWith("<<")) {
    for (const e of scanPdfDictEntries(charProcsDict)) {
      const name = decodePdfName(e.decodedKey.slice(1));
      const procRef = parseRefNum(charProcsDict.slice(e.valueStart, e.valueEnd));
      const procBytes = procRef !== null ? rawObjMap.get(procRef) : undefined;
      if (procBytes) {
        const info = computeCharProcBBox(procBytes, defaultBBox);
        glyphBoxes.set(name, info.bbox);
      }
    }
  }
  return {
    objNum,
    subtype: "Type3",
    codeBytes: 1,
    fontMatrix,
    defaultBBox,
    widths,
    defaultWidth: 0,
    codeToGlyphName,
    glyphBoxes,
  };
}

function parseCidWidths(
  raw: string | undefined,
  objMap: ReadonlyMap<number, string>,
): Map<number, number> {
  const widths = new Map<number, number>();
  const text = resolveDictText(raw, objMap).trim();
  if (!text.startsWith("[")) return widths;
  const tokens = tokenizeContentStream(
    new TextEncoder().encode(text.slice(1, text.lastIndexOf("]"))),
  );
  if (!tokens) return widths;
  let i = 0;
  while (i < tokens.length) {
    const start = tokens[i];
    const next = tokens[i + 1];
    if (start?.kind !== "number" || !next) break;
    if (next.kind === "array") {
      next.items.forEach((it, offset) => {
        if (it.kind === "number") widths.set(start.value + offset, it.value);
      });
      i += 2;
      continue;
    }
    const end = next.kind === "number" ? next.value : start.value;
    const wTok = tokens[i + 2];
    if (wTok?.kind === "number") {
      for (let c = start.value; c <= end; c++) widths.set(c, wTok.value);
    }
    i += 3;
  }
  return widths;
}

function parseType0Metrics(
  objNum: number,
  dict: string,
  objMap: ReadonlyMap<number, string>,
): FontMetrics | null {
  const enc = getDictEntryValue(dict, "/Encoding")?.trim() ?? "";
  if (enc !== "/Identity-H") return null;
  const descRaw = resolveDictText(getDictEntryValue(dict, "/DescendantFonts"), objMap);
  const descRef = /\[?\s*(\d+)\s+\d+\s+R/.exec(descRaw)?.[1];
  const descDict = descRef ? (objMap.get(Number.parseInt(descRef, 10)) ?? "") : "";
  const dwRaw = getDictEntryValue(descDict, "/DW");
  const defaultWidth = dwRaw ? Number.parseFloat(dwRaw) || 1000 : 1000;
  const widths = parseCidWidths(getDictEntryValue(descDict, "/W"), objMap);
  const fdDict = resolveDictText(getDictEntryValue(descDict, "/FontDescriptor"), objMap);
  const defaultBBox = parseBoxArray(getDictEntryValue(fdDict, "/FontBBox"), objMap, {
    left: 0,
    bottom: -200,
    right: 1000,
    top: 800,
  });
  return {
    objNum,
    subtype: "Type0",
    codeBytes: 2,
    fontMatrix: [0.001, 0, 0, 0.001, 0, 0],
    defaultBBox,
    widths,
    defaultWidth,
  };
}

/**
 * Parses font metrics for a single font indirect object. Returns `null` for unsupported
 * encodings (e.g. `/Identity-V`, custom CMaps) so callers can fail closed.
 */
export function parseFontMetrics(
  objNum: number,
  objMap: ReadonlyMap<number, string>,
  rawObjMap: ReadonlyMap<number, Uint8Array>,
): FontMetrics | null {
  const dict = objMap.get(objNum);
  if (!dict) return null;
  const subtype = getDictEntryValue(dict, "/Subtype")?.trim();
  if (subtype === "/Type3") return parseType3Metrics(objNum, dict, objMap, rawObjMap);
  if (subtype === "/Type0") return parseType0Metrics(objNum, dict, objMap);
  if (subtype === "/Type1" || subtype === "/MMType1" || subtype === "/TrueType") {
    const firstChar = Number.parseInt(getDictEntryValue(dict, "/FirstChar") ?? "0", 10) || 0;
    const widthArr = parseNumberArray(getDictEntryValue(dict, "/Widths"), objMap);
    const widths = new Map<number, number>();
    widthArr.forEach((w, i) => {
      widths.set(firstChar + i, w);
    });
    const fdDict = resolveDictText(getDictEntryValue(dict, "/FontDescriptor"), objMap);
    const defaultBBox = parseBoxArray(getDictEntryValue(fdDict, "/FontBBox"), objMap, {
      left: 0,
      bottom: -200,
      right: 500,
      top: 800,
    });
    return {
      objNum,
      subtype: subtype.slice(1) as "Type1" | "MMType1" | "TrueType",
      codeBytes: 1,
      fontMatrix: [0.001, 0, 0, 0.001, 0, 0],
      defaultBBox,
      widths,
      defaultWidth: 500,
    };
  }
  return null;
}

/** Extracts 1-byte or 2-byte big-endian glyph codes from a PDF string operand. */
export function extractGlyphCodes(bytes: Uint8Array, codeBytes: 1 | 2): number[] {
  const out: number[] = [];
  if (codeBytes === 2) {
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      out.push(((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0));
    }
    return out;
  }
  for (let i = 0; i < bytes.length; i++) out.push(bytes[i] ?? 0);
  return out;
}

/** Encodes a sequence of glyph codes back into a PDF hex string `<...>`. */
export function encodeGlyphCodesHex(codes: readonly number[], codeBytes: 1 | 2): string {
  const bytes = new Uint8Array(codes.length * codeBytes);
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i] ?? 0;
    if (codeBytes === 2) {
      bytes[i * 2] = (code >> 8) & 0xff;
      bytes[i * 2 + 1] = code & 0xff;
    } else {
      bytes[i] = code & 0xff;
    }
  }
  return serializeHexString(bytes);
}

/** Computes a glyph's horizontal unscaled displacement `w0` and page-space ink bounding box. */
export function measureGlyphInPageSpace(
  font: FontMetrics,
  code: number,
  trm: Matrix6,
): { w0: number; pageBox: PdfBox } {
  const rawW = font.widths.get(code) ?? font.defaultWidth;
  const w0 = rawW * font.fontMatrix[0];
  let localBox = font.defaultBBox;
  if (font.subtype === "Type3" && font.codeToGlyphName && font.glyphBoxes) {
    const glyphName = font.codeToGlyphName.get(code);
    const procBox = glyphName ? font.glyphBoxes.get(glyphName) : undefined;
    if (procBox) localBox = procBox;
  } else if (font.subtype !== "Type3") {
    localBox = {
      left: 0,
      bottom: Math.min(font.defaultBBox.bottom, -200),
      right: Math.max(rawW, 1),
      top: Math.max(font.defaultBBox.top, 700),
    };
  }
  const fullMat = multiplyMatrices(trm, font.fontMatrix);
  return { w0, pageBox: transformPdfBox(localBox, fullMat) };
}

/** Formats surviving glyph runs and exact `TJ` numeric offsets without modifying `Tlm`. */
export function formatTjArray(
  items: ReadonlyArray<{ kind: "codes"; codes: number[] } | { kind: "adj"; value: number }>,
  codeBytes: 1 | 2,
): string {
  const parts = items.map((item) =>
    item.kind === "codes"
      ? encodeGlyphCodesHex(item.codes, codeBytes)
      : Number(item.value.toFixed(4)).toString(),
  );
  return `[${parts.join(" ")}] TJ`;
}
