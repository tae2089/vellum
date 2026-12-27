import { decodePdfStringBytes, scanPdfDictEntries } from "./pdf-dict-strip.js";
import { PdfFontMappings } from "./pdf-font-mappings.js";

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: false });
const UTF8_STRICT = new TextDecoder("utf-8", { fatal: true });
const UTF16BE_DECODER = new TextDecoder("utf-16be", { fatal: false });
const UTF16LE_DECODER = new TextDecoder("utf-16le", { fatal: false });

export interface FontRegistry {
  cmapsByObj: Map<number, Map<number, number>>;
  unmappedCidObjs: Set<number>;
  allCmaps: Map<number, number>[];
}

function parseHexBytes(hexInner: string): Uint8Array | null {
  const compact = hexInner.replace(/\s+/g, "");
  if (compact.length === 0 || !/^[0-9A-Fa-f]+$/.test(compact)) return null;
  const padded = compact.length % 2 === 1 ? `${compact}0` : compact;
  const out = new Uint8Array(padded.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function pushHexCandidates(hexInner: string, corpus: string[]): Uint8Array | null {
  const bytes = parseHexBytes(hexInner);
  if (!bytes) return null;
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    corpus.push(UTF16BE_DECODER.decode(bytes.subarray(2)));
    return bytes;
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    corpus.push(UTF16LE_DECODER.decode(bytes.subarray(2)));
    return bytes;
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    corpus.push(UTF8_DECODER.decode(bytes.subarray(3)));
    return bytes;
  }
  let latin1 = "";
  for (let i = 0; i < bytes.length; i++) latin1 += String.fromCharCode(bytes[i] ?? 0);
  corpus.push(latin1);
  try {
    corpus.push(UTF8_STRICT.decode(bytes));
  } catch {
    // Not strict UTF-8.
  }
  if (bytes.length >= 2 && bytes.length % 2 === 0) {
    corpus.push(UTF16BE_DECODER.decode(bytes));
  }
  return bytes;
}

function decodeWithCMap(bytes: Uint8Array, cmap: ReadonlyMap<number, number>): string | null {
  if (bytes.length === 0) return null;
  let out = "";
  let hits = 0;
  if (bytes.length % 2 === 0) {
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      const code = ((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0);
      const cp = cmap.get(code);
      if (cp !== undefined) {
        out += String.fromCodePoint(cp);
        hits += 1;
      }
    }
    if (hits > 0) return out;
  }
  for (let i = 0; i < bytes.length; i++) {
    const cp = cmap.get(bytes[i] ?? 0);
    if (cp !== undefined) {
      out += String.fromCodePoint(cp);
      hits += 1;
    }
  }
  return hits > 0 ? out : null;
}

export function buildFontRegistry(
  dictionaries: ReadonlyMap<number, string>,
  streams: ReadonlyMap<number, Uint8Array>,
  reasons: string[],
): FontRegistry {
  const cmapsByObj = new Map<number, Map<number, number>>();
  const unmappedCidObjs = new Set<number>();
  const allCmaps: Map<number, number>[] = [];
  let mapper: PdfFontMappings | null = null;
  try {
    mapper = new PdfFontMappings(dictionaries, streams);
  } catch {
    reasons.push("Failed to initialize PDF /ToUnicode font mapping reader.");
    return { cmapsByObj, unmappedCidObjs, allCmaps };
  }

  for (const [objId, dict] of dictionaries) {
    if (!/\/Type\s*\/Font\b/.test(dict)) continue;
    try {
      const map = mapper.read(dict);
      if (map) {
        cmapsByObj.set(objId, map);
        allCmaps.push(map);
      } else if (
        /\/Encoding\s*\/Identity-[HV]\b/.test(dict) ||
        /\/Subtype\s*\/Type0\b/.test(dict)
      ) {
        unmappedCidObjs.add(objId);
      }
    } catch {
      reasons.push(`Failed to read /ToUnicode CMap for font object ${objId}.`);
    }
  }
  return { cmapsByObj, unmappedCidObjs, allCmaps };
}

export function readBalancedLiteralEnd(text: string, start: number): number {
  let i = start + 1;
  let depth = 1;
  while (i < text.length && depth > 0) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    i += 1;
  }
  return i;
}

function decodeHexWithActiveFont(
  bytes: Uint8Array,
  activeFontObj: number | undefined,
  registry: FontRegistry,
  reasons: string[],
): string | null {
  if (activeFontObj !== undefined) {
    const cmap = registry.cmapsByObj.get(activeFontObj);
    if (cmap) return decodeWithCMap(bytes, cmap);
    if (registry.unmappedCidObjs.has(activeFontObj)) {
      reasons.push(
        `Glyph-encoded text uses font object ${activeFontObj} without a /ToUnicode map.`,
      );
      return null;
    }
  }
  for (const cmap of registry.allCmaps) {
    const decoded = decodeWithCMap(bytes, cmap);
    if (decoded) return decoded;
  }
  return null;
}

interface OpScanState {
  activeFontObj: number | undefined;
  lastName: string;
  inArray: boolean;
  arrayPlain: string;
  arrayMapped: string;
}

function handleHexToken(
  tok: string,
  state: OpScanState,
  registry: FontRegistry,
  corpus: string[],
  reasons: string[],
): void {
  const bytes = pushHexCandidates(tok.slice(1, -1), corpus);
  if (!bytes) return;
  const mapped = decodeHexWithActiveFont(bytes, state.activeFontObj, registry, reasons);
  if (mapped !== null) {
    corpus.push(mapped);
    if (state.inArray) state.arrayMapped += mapped;
  }
  if (state.inArray) state.arrayPlain += decodePdfStringBytes(tok);
}

function handleOperatorToken(
  tok: string,
  state: OpScanState,
  fontMap: ReadonlyMap<string, number>,
  corpus: string[],
): void {
  if (tok === "[") {
    state.inArray = true;
    state.arrayPlain = "";
    state.arrayMapped = "";
  } else if (tok === "]") {
    if (state.arrayPlain) corpus.push(state.arrayPlain);
    if (state.arrayMapped) corpus.push(state.arrayMapped);
    state.inArray = false;
  } else if (tok === "Tf") {
    state.activeFontObj = fontMap.get(state.lastName);
  } else if (tok.startsWith("/")) {
    state.lastName = tok;
  }
}

export function extractStringsAndOperators(
  text: string,
  fontMap: ReadonlyMap<string, number>,
  registry: FontRegistry,
  corpus: string[],
  reasons: string[],
): void {
  const tokenRe = /\/[^\s/<>[\]()%]+|\(|\)|<(?![<])[0-9A-Fa-f\s]*>|\[|\]|\bTf\b|\bTJ\b/g;
  const state: OpScanState = {
    activeFontObj: undefined,
    lastName: "",
    inArray: false,
    arrayPlain: "",
    arrayMapped: "",
  };
  let pos = 0;

  while (pos < text.length) {
    tokenRe.lastIndex = pos;
    const m = tokenRe.exec(text);
    if (!m) break;
    const tok = m[0];
    pos = m.index + tok.length;

    if (tok === "(") {
      const end = readBalancedLiteralEnd(text, m.index);
      const decoded = decodePdfStringBytes(text.slice(m.index, end));
      corpus.push(decoded);
      if (state.inArray) state.arrayPlain += decoded;
      pos = end;
    } else if (tok.startsWith("<")) {
      handleHexToken(tok, state, registry, corpus, reasons);
    } else {
      handleOperatorToken(tok, state, fontMap, corpus);
    }
  }
}

function collectArrayStrings(arr: string, corpus: string[]): void {
  let i = 1;
  while (i < arr.length) {
    const ch = arr[i];
    if (ch === "(") {
      const end = readBalancedLiteralEnd(arr, i);
      corpus.push(decodePdfStringBytes(arr.slice(i, end)));
      i = end;
      continue;
    }
    if (ch === "<" && arr[i + 1] !== "<") {
      const close = arr.indexOf(">", i + 1);
      if (close < 0) break;
      pushHexCandidates(arr.slice(i + 1, close), corpus);
      i = close + 1;
      continue;
    }
    i += 1;
  }
}

export function collectDictionaryStrings(dict: string, corpus: string[]): void {
  for (const entry of scanPdfDictEntries(dict)) {
    const val = dict.slice(entry.valueStart, entry.valueEnd).trim();
    if (val.startsWith("(") && val.endsWith(")")) corpus.push(decodePdfStringBytes(val));
    else if (val.startsWith("<<") && val.endsWith(">>")) collectDictionaryStrings(val, corpus);
    else if (val.startsWith("<") && val.endsWith(">")) pushHexCandidates(val.slice(1, -1), corpus);
    else if (val.startsWith("[")) collectArrayStrings(val, corpus);
  }
}
