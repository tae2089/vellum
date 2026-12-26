import {
  attachmentFields,
  type PdfObjectMap,
  pdfDictionaryEntries,
} from "./pdf-attachment-values.js";
import { buildClassicTrailer, type readIncrementalSource } from "./pdf-classic-xref.js";
import { concatBytes } from "./pdf-crypto.js";
import { layerArray, type resolveOcContext } from "./pdf-layer-reader.js";
import { decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { scanPdfReferences } from "./pdf-reference-scan.js";

// Only rewrite top-level keys. In particular, /BaseState /OFF contains
// a name value, and /Order and /Configs can refer to the same arrays.
function updateDictionary(dict: string, updates: Map<string, string>): string {
  let result = "";
  let offset = 0;
  const replaced = new Set<string>();
  for (const { name, start, keyEnd, end } of pdfDictionaryEntries(dict)) {
    const replacement = updates.get(name);
    if (replacement === undefined) continue;
    // Earlier writers could append a direct /OFF after an indirect /OFF.
    if (replaced.has(name)) result += dict.slice(offset, start);
    else result += `${dict.slice(offset, keyEnd)} ${replacement}`;
    offset = end;
    replaced.add(name);
  }
  if (updates.size === replaced.size) return result + dict.slice(offset);
  result += dict.slice(offset, -2);
  for (const [key, value] of updates) if (!replaced.has(key)) result += ` /${key} ${value}`;
  return `${result} >>`;
}

export function rewriteLayerVisibility(
  { dDict, ocDict, hostDict }: NonNullable<ReturnType<typeof resolveOcContext>>,
  hiddenObjNums: number[],
  objects: PdfObjectMap,
): string {
  const hidden = new Set(hiddenObjNums);
  const off = Array.from(hidden, (n) => `${n} ${objects.get(n)?.generationNumber ?? 0} R`);
  const updates = new Map([["OFF", `[${off.join(" ")}]`]]);
  const fields = attachmentFields(dDict);
  if (fields.get("BaseState") === "/OFF") updates.set("BaseState", "/ON");
  if (fields.has("ON")) {
    const kept = new Set<string>();
    for (const { objectNumber, generationNumber } of scanPdfReferences(
      layerArray(fields.get("ON"), objects),
    )) {
      if (
        !hidden.has(objectNumber) &&
        objects.get(objectNumber)?.generationNumber === generationNumber
      ) {
        kept.add(`${objectNumber} ${generationNumber} R`);
      }
    }
    updates.set("ON", `[${[...kept].join(" ")}]`);
  }

  // Replace shared arrays locally in /D without changing their other users.
  const config = updateDictionary(dDict, updates);
  if (!ocDict) return config;
  const properties = updateDictionary(ocDict, new Map([["D", config]]));
  return hostDict
    ? updateDictionary(hostDict, new Map([["OCProperties", properties]]))
    : properties;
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
  { trailer, size, generations }: ReturnType<typeof readIncrementalSource>,
): Uint8Array {
  const trimmedBody = updatedBody.trim();
  if (trailer.prevXref < 0) {
    const text = decodeRawLatin1(originalBytes);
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
  const xref = buildClassicTrailer(new Map([[objNum, objOffset]]), generations, xrefOffset, {
    ...trailer,
    size,
  });
  return concatBytes([originalBytes, encodeRawLatin1(objBlock), xref]);
}
