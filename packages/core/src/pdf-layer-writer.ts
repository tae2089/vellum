import { decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { scanPdfReferences } from "./pdf-reference-scan.js";

function skipLiteralParen(text: string, openIdx: number): number {
  let i = openIdx + 1;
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
  return i - 1;
}

export function findBalancedDictRange(
  text: string,
  openIdx: number,
): { start: number; end: number } | null {
  if (text[openIdx] !== "<" || text[openIdx + 1] !== "<") return null;
  let depth = 0;
  for (let i = openIdx; i < text.length - 1; i++) {
    if (text[i] === "(") {
      i = skipLiteralParen(text, i);
      continue;
    }
    if (text[i] === "<" && text[i + 1] === "<") {
      depth += 1;
      i += 1;
    } else if (text[i] === ">" && text[i + 1] === ">") {
      depth -= 1;
      i += 1;
      if (depth === 0) return { start: openIdx, end: i + 1 };
    }
  }
  return null;
}

type LayerObjects = ReadonlyMap<number, { generationNumber: number }>;

function hiddenReferences(hidden: Set<number>, objects: LayerObjects) {
  return Array.from(hidden, (n) => `${n} ${objects.get(n)?.generationNumber ?? 0} R`).join(" ");
}

/** Rewrites `/OFF` (and normalizes `/BaseState` / `/ON`) inside an OCG `/D` dictionary. */
export function rewriteLayerDefaultDict(
  dDict: string,
  hiddenObjNums: number[],
  objects: LayerObjects,
): string {
  const hiddenSet = new Set(hiddenObjNums);
  const newOffStr = `/OFF [${hiddenReferences(hiddenSet, objects)}]`;
  let next = dDict;
  if (/\/OFF\s*\[[^\]]*\]/s.test(next)) {
    next = next.replace(/\/OFF\s*\[[^\]]*\]/s, newOffStr);
  } else if (next.trimEnd().endsWith(">>")) {
    next = next.replace(/>>\s*$/, ` ${newOffStr} >>`);
  }
  next = next.replace(/\/BaseState\s*\/OFF\b/, "/BaseState /ON");
  const onMatch = /\/ON\s*\[([^\]]*)\]/s.exec(next);
  if (onMatch?.[1] !== undefined) {
    const keptOn = new Set<string>();
    for (const { objectNumber, generationNumber } of scanPdfReferences(onMatch[1])) {
      if (!hiddenSet.has(objectNumber)) keptOn.add(`${objectNumber} ${generationNumber} R`);
    }
    const newOnStr = `/ON [${[...keptOn].join(" ")}]`;
    next = next.replace(/\/ON\s*\[[^\]]*\]/s, newOnStr);
  }
  return next;
}

export function rewriteOcPropertiesDict(
  ocDict: string,
  hiddenObjNums: number[],
  objects: LayerObjects,
): string {
  const dMatch = /\/D\s*<</.exec(ocDict);
  if (dMatch) {
    const openIdx = ocDict.indexOf("<<", dMatch.index);
    const dRange = findBalancedDictRange(ocDict, openIdx);
    if (dRange) {
      const updatedD = rewriteLayerDefaultDict(
        ocDict.slice(dRange.start, dRange.end),
        hiddenObjNums,
        objects,
      );
      return `${ocDict.slice(0, dRange.start)}${updatedD}${ocDict.slice(dRange.end)}`;
    }
  }
  const newOffStr = `/OFF [${hiddenReferences(new Set(hiddenObjNums), objects)}]`;
  return ocDict.replace(/>>\s*$/, ` /D << ${newOffStr} >> >>`);
}

function findPrevStartXref(text: string): number | null {
  const matches = [...text.matchAll(/startxref\s+(\d+)/g)];
  const last = matches.at(-1)?.[1];
  if (!last) return null;
  const parsed = Number.parseInt(last, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function findTrailerSize(text: string, minSize: number): number {
  const matches = [...text.matchAll(/\/Size\s+(\d+)/g)];
  let maxSize = minSize;
  for (const m of matches) {
    const val = Number.parseInt(m[1] ?? "0", 10);
    if (Number.isFinite(val) && val > maxSize) maxSize = val;
  }
  return maxSize;
}

/**
 * Appends a valid PDF incremental update for a single modified object so original
 * byte offsets, `startxref`, and `/Prev` remain exact (#500, #501).
 */
export function appendIncrementalObjectUpdate(
  originalBytes: Uint8Array,
  objNum: number,
  generationNum: number,
  updatedBody: string,
  rootObjNum: number,
  rootGeneration = 0,
): Uint8Array {
  const text = decodeRawLatin1(originalBytes);
  const prevXref = findPrevStartXref(text);
  const trimmedBody = updatedBody.trim();

  if (prevXref === null) {
    // Fallback for headerless synthetic PDF snippets without xref/startxref (e.g. unit fixtures).
    const objRegex = new RegExp(
      `((?:^|\\r|\\n)${objNum}\\s+${generationNum}\\s+obj\\b)[\\s\\S]*?(endobj)`,
    );
    const match = objRegex.exec(text);
    if (!match) return new Uint8Array(originalBytes);
    const bodyStart = match.index + (match[1]?.length ?? 0);
    const bodyEnd = match.index + match[0].length - "endobj".length;
    const replacement = encodeRawLatin1(`\n${trimmedBody}\n`);
    const out = new Uint8Array(
      originalBytes.byteLength - (bodyEnd - bodyStart) + replacement.byteLength,
    );
    out.set(originalBytes.subarray(0, bodyStart), 0);
    out.set(replacement, bodyStart);
    out.set(originalBytes.subarray(bodyEnd), bodyStart + replacement.byteLength);
    return out;
  }

  const sep =
    originalBytes.byteLength > 0 && originalBytes[originalBytes.byteLength - 1] !== 0x0a
      ? "\n"
      : "";
  const objOffset = originalBytes.byteLength + sep.length;
  const objBlock = `${sep}${objNum} ${generationNum} obj\n${trimmedBody}\nendobj\n`;
  const xrefOffset = originalBytes.byteLength + objBlock.length;
  const size = findTrailerSize(text, objNum + 1);
  const offStr = String(objOffset).padStart(10, "0");
  const genStr = String(generationNum).padStart(5, "0");
  const xref =
    objNum === 0
      ? `xref\n0 1\n${offStr} ${genStr} n \n`
      : `xref\n0 1\n0000000000 65535 f \n${objNum} 1\n${offStr} ${genStr} n \n`;
  const trailer = `trailer\n<< /Size ${size} /Root ${rootObjNum} ${rootGeneration} R /Prev ${prevXref} >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  const suffix = encodeRawLatin1(objBlock + xref + trailer);

  const out = new Uint8Array(originalBytes.byteLength + suffix.byteLength);
  out.set(originalBytes, 0);
  out.set(suffix, originalBytes.byteLength);
  return out;
}
