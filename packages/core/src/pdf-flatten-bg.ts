import { zlibInflateSync } from "./pdf-flate-inflate.js";
import { type ParsedIndirectObject, splitObjectStream } from "./pdf-object-parser.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";

export type ImageBackdrop =
  { kind: "solid"; rgb: readonly [number, number, number] } | { kind: "unknown"; reason: string };

function getObjDict(obj: ParsedIndirectObject): string {
  const sp = splitObjectStream(obj.bodyBytes);
  return decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes);
}

function getInflatedStreamText(obj: ParsedIndirectObject): string | null {
  const sp = splitObjectStream(obj.bodyBytes);
  if (!sp) return null;
  const dict = decodeRawLatin1(obj.bodyBytes.subarray(0, sp.dictEnd));
  const raw = obj.bodyBytes.subarray(sp.dataStart, sp.dataEnd);
  const filter = /\/Filter\s*(\/[A-Za-z0-9]+|\[[^\]]*\])/.exec(dict)?.[1]?.trim() ?? "";
  if (filter && filter !== "/FlateDecode") return null;
  const buf = filter === "/FlateDecode" ? zlibInflateSync(raw) : raw;
  return buf ? decodeRawLatin1(buf) : null;
}

function addContentRefsFromVal(
  val: string,
  objMap: ReadonlyMap<number, ParsedIndirectObject>,
  out: Set<number>,
  visited: Set<number>,
): void {
  for (const m of val.matchAll(/(\d+)\s+\d+\s+R\b/g)) {
    const id = Number.parseInt(m[1] ?? "0", 10);
    if (id <= 0 || visited.has(id)) continue;
    visited.add(id);
    const target = objMap.get(id);
    if (!target) continue;
    const sp = splitObjectStream(target.bodyBytes);
    if (sp) {
      out.add(id);
    } else {
      addContentRefsFromVal(decodeRawLatin1(target.bodyBytes), objMap, out, visited);
    }
  }
}

/**
 * Collects object IDs that are genuine PDF page or Form XObject content streams so color
 * operator rewriting never mutates embedded attachments, fonts, or metadata (#1030).
 */
export function collectContentStreamIds(
  objMap: ReadonlyMap<number, ParsedIndirectObject>,
): Set<number> {
  const out = new Set<number>();
  const visited = new Set<number>();
  for (const [id, obj] of objMap.entries()) {
    const dict = getObjDict(obj);
    if (/\/Subtype\s*\/Form\b/.test(dict) && splitObjectStream(obj.bodyBytes)) {
      out.add(id);
      continue;
    }
    if (!/\/Type\s*\/Page\b/.test(dict) || /\/Type\s*\/Pages\b/.test(dict)) continue;
    const arr = /\/Contents\s*\[([\s\S]*?)\]/.exec(dict)?.[1];
    if (arr) {
      addContentRefsFromVal(arr, objMap, out, visited);
      continue;
    }
    const single = /\/Contents\s+(\d+\s+\d+\s+R)\b/.exec(dict)?.[1];
    if (single) addContentRefsFromVal(single, objMap, out, visited);
  }
  return out;
}

function findXObjectNamesForImage(
  resDict: string,
  imageObjNum: number,
  objMap: ReadonlyMap<number, ParsedIndirectObject>,
): string[] {
  const names: string[] = [];
  let xobjText = "";
  const xobjRef = /\/XObject\s+(\d+)\s+\d+\s+R\b/.exec(resDict)?.[1];
  if (xobjRef) {
    const obj = objMap.get(Number.parseInt(xobjRef, 10));
    xobjText = obj ? getObjDict(obj) : "";
  } else {
    const m = /\/XObject\s*<<([\s\S]*?)>>/.exec(resDict);
    xobjText = m?.[1] ?? "";
  }
  const re = new RegExp(`/([A-Za-z0-9._+-]+)\\s+${imageObjNum}\\s+\\d+\\s+R\\b`, "g");
  for (const m of xobjText.matchAll(re)) {
    if (m[1]) names.push(m[1]);
  }
  return names;
}

function parseColorRgbFromOps(prefix: string): readonly [number, number, number] | null {
  const ops = [
    ...prefix.matchAll(/([0-9.]+)(?:\s+([0-9.]+)\s+([0-9.]+)(?:\s+([0-9.]+))?)?\s+(g|rg|k)\b/g),
  ];
  const last = ops.at(-1);
  if (!last) return null;
  const op = last[5];
  if (op === "g") {
    const g = Math.max(0, Math.min(1, Number.parseFloat(last[1] ?? "1")));
    const v = Math.round(g * 255);
    return [v, v, v];
  }
  if (op === "rg") {
    const r = Math.max(0, Math.min(1, Number.parseFloat(last[1] ?? "1")));
    const g = Math.max(0, Math.min(1, Number.parseFloat(last[2] ?? "1")));
    const b = Math.max(0, Math.min(1, Number.parseFloat(last[3] ?? "1")));
    return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
  }
  if (op === "k") {
    const c = Number.parseFloat(last[1] ?? "0");
    const m = Number.parseFloat(last[2] ?? "0");
    const y = Number.parseFloat(last[3] ?? "0");
    const k = Number.parseFloat(last[4] ?? "0");
    return [
      Math.round(255 * Math.max(0, 1 - c) * Math.max(0, 1 - k)),
      Math.round(255 * Math.max(0, 1 - m) * Math.max(0, 1 - k)),
      Math.round(255 * Math.max(0, 1 - y) * Math.max(0, 1 - k)),
    ];
  }
  return null;
}

function classifyBackdropPrefix(prefix: string): ImageBackdrop {
  const trimmed = prefix.trim();
  if (!trimmed) return { kind: "solid", rgb: [255, 255, 255] };
  const hasPaintFill = /\b(?:re\s+(?:f\*?|F|B\*?)|f\*?|F)\b/.test(trimmed);
  const hasPriorImageOrShading = /\b(?:Do|sh)\b/.test(trimmed);
  if (hasPriorImageOrShading) {
    return { kind: "unknown", reason: "prior image or shading lies beneath /SMask image" };
  }
  if (!hasPaintFill) return { kind: "solid", rgb: [255, 255, 255] };
  const rgb = parseColorRgbFromOps(trimmed);
  if (!rgb) {
    return { kind: "unknown", reason: "unrecognized backdrop color beneath /SMask image" };
  }
  return { kind: "solid", rgb };
}

function readPageContentText(
  pageDict: string,
  objMap: ReadonlyMap<number, ParsedIndirectObject>,
): string | null {
  const ids = new Set<number>();
  const visited = new Set<number>();
  const arr = /\/Contents\s*\[([\s\S]*?)\]/.exec(pageDict)?.[1];
  if (arr) addContentRefsFromVal(arr, objMap, ids, visited);
  else {
    const single = /\/Contents\s+(\d+\s+\d+\s+R)\b/.exec(pageDict)?.[1];
    if (single) addContentRefsFromVal(single, objMap, ids, visited);
  }
  const parts: string[] = [];
  for (const id of ids) {
    const obj = objMap.get(id);
    if (!obj) return null;
    const text = getInflatedStreamText(obj);
    if (text === null) return null;
    parts.push(text);
  }
  return parts.join("\n");
}

function resolvePageResourcesDict(
  dict: string,
  objMap: ReadonlyMap<number, ParsedIndirectObject>,
): string {
  const ref = /\/Resources\s+(\d+)\s+\d+\s+R\b/.exec(dict)?.[1];
  if (ref) {
    const obj = objMap.get(Number.parseInt(ref, 10));
    return obj ? getObjDict(obj) : "";
  }
  return dict;
}

function inspectObjectBackdrop(
  obj: ParsedIndirectObject,
  imageObjNum: number,
  objMap: ReadonlyMap<number, ParsedIndirectObject>,
): { kind: "none" } | ImageBackdrop {
  const dict = getObjDict(obj);
  const isPage = /\/Type\s*\/Page\b/.test(dict) && !/\/Type\s*\/Pages\b/.test(dict);
  const isForm = /\/Subtype\s*\/Form\b/.test(dict) && splitObjectStream(obj.bodyBytes) !== null;
  if (!isPage && !isForm) return { kind: "none" };
  const names = findXObjectNamesForImage(
    resolvePageResourcesDict(dict, objMap),
    imageObjNum,
    objMap,
  );
  if (names.length === 0) return { kind: "none" };
  const streamText = isPage ? readPageContentText(dict, objMap) : getInflatedStreamText(obj);
  if (streamText === null) {
    return { kind: "unknown", reason: "content stream unreadable for backdrop detection" };
  }
  let resolved: readonly [number, number, number] | null = null;
  for (const name of names) {
    const idx = streamText.search(new RegExp(`/${name}\\s+Do\\b`));
    if (idx < 0) continue;
    const bd = classifyBackdropPrefix(streamText.slice(0, idx));
    if (bd.kind === "unknown") return bd;
    if (
      resolved &&
      (resolved[0] !== bd.rgb[0] || resolved[1] !== bd.rgb[1] || resolved[2] !== bd.rgb[2])
    ) {
      return { kind: "unknown", reason: "image reused over different backdrop colors" };
    }
    resolved = bd.rgb;
  }
  return resolved ? { kind: "solid", rgb: resolved } : { kind: "none" };
}

/**
 * Inspects page and form content streams to determine the solid RGB backdrop drawn before
 * an `/SMask` image, returning `unknown` when flattening over white would corrupt appearance (#1033).
 */
export function detectImageBackdrop(
  imageObjNum: number,
  objMap: ReadonlyMap<number, ParsedIndirectObject>,
): ImageBackdrop {
  let resolved: readonly [number, number, number] | null = null;
  for (const obj of objMap.values()) {
    const bd = inspectObjectBackdrop(obj, imageObjNum, objMap);
    if (bd.kind === "none") continue;
    if (bd.kind === "unknown") return bd;
    if (
      resolved &&
      (resolved[0] !== bd.rgb[0] || resolved[1] !== bd.rgb[1] || resolved[2] !== bd.rgb[2])
    ) {
      return { kind: "unknown", reason: "image reused over different backdrop colors" };
    }
    resolved = bd.rgb;
  }
  return resolved ? { kind: "solid", rgb: resolved } : { kind: "solid", rgb: [255, 255, 255] };
}

export function rgbToGrayVal(r: number, g: number, b: number): number {
  return Math.max(0, Math.min(1, 0.2126 * r + 0.7152 * g + 0.0722 * b));
}

export function rgbToCmykVals(
  r: number,
  g: number,
  b: number,
): readonly [number, number, number, number] {
  const k = 1 - Math.max(r, g, b);
  if (k >= 0.9999) return [0, 0, 0, 1];
  const denom = 1 - k;
  return [(1 - r - k) / denom, (1 - g - k) / denom, (1 - b - k) / denom, k];
}

export function convertStreamOperators(
  text: string,
  target: "grayscale" | "cmyk",
): { text: string; count: number } {
  let count = 0;
  const rgbOpRe = /([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)\s+(rg|RG|sc|SC|scn|SCN)\b/g;
  const next = text.replace(rgbOpRe, (_m, rs: string, gs: string, bs: string, op: string) => {
    const r = Number.parseFloat(rs);
    const g = Number.parseFloat(gs);
    const b = Number.parseFloat(bs);
    const isStroke = op === "RG" || op === "SC" || op === "SCN";
    count += 1;
    if (target === "grayscale") {
      return `${rgbToGrayVal(r, g, b).toFixed(3)} ${isStroke ? "G" : "g"}`;
    }
    const [c, m, y, k] = rgbToCmykVals(r, g, b);
    return `${c.toFixed(3)} ${m.toFixed(3)} ${y.toFixed(3)} ${k.toFixed(3)} ${isStroke ? "K" : "k"}`;
  });
  return { text: next, count };
}
