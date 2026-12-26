import { VellumError } from "./errors.js";
import { assertPdfObjectNumber, parseRewriteObjects } from "./pdf-classic-xref.js";
import { concatBytes } from "./pdf-crypto.js";
import { findBalancedDictRange, stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";
import type { ParsedIndirectObject } from "./pdf-object-parser.js";
import {
  decodeRawLatin1,
  decodeTrailerTail,
  encodePdfTextString,
  encodeRawLatin1,
  hasNonAsciiText,
} from "./pdf-raw-latin1.js";
import { pdfReferencePairs, pdfReferenceStrings, scanPdfReferences } from "./pdf-reference-scan.js";

const UTF8_ENC = new TextEncoder();

export interface PdfA3AttachmentInput {
  fileName: string;
  mimeType: string;
  relationship?: "Source" | "Data" | "Alternative" | "Supplement" | "Unspecified";
  bytes: Uint8Array;
}

function escapeAsciiFallbackName(name: string): string {
  const safe = hasNonAsciiText(name) ? name.replace(/[^\x20-\x7e]/g, "_") : name;
  return `(${safe.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)")})`;
}

function readExistingNamesDict(
  rawCat: string,
  objMap: ReadonlyMap<number, ParsedIndirectObject>,
): string {
  const ind = /\/Names\s+(\d+)\s+\d+\s+R\b/.exec(rawCat);
  if (ind?.[1]) {
    const obj = objMap.get(Number.parseInt(ind[1], 10));
    return obj ? decodeRawLatin1(obj.bodyBytes).trim() : "<< >>";
  }
  const range = findBalancedDictRange(rawCat, "/Names");
  return range ? rawCat.slice(range.dictStart, range.dictEnd) : "<< >>";
}

function collectNameTreePairs(
  nodeDict: string,
  objMap: ReadonlyMap<number, ParsedIndirectObject>,
  visited: Set<number>,
  pairs: string[],
  keys: Set<string>,
): void {
  const arr = /\/Names\s*\[([\s\S]*?)\]/.exec(nodeDict)?.[1]?.trim() ?? "";
  if (arr) {
    pairs.push(arr);
    for (const { key } of pdfReferencePairs(arr)) {
      if (key.startsWith("(") || key.startsWith("<")) keys.add(key);
    }
  }
  const kidsBody = /\/Kids\s*\[([\s\S]*?)\]/.exec(nodeDict)?.[1] ?? "";
  for (const { objectNumber: kidId } of scanPdfReferences(kidsBody)) {
    if (visited.has(kidId)) continue;
    visited.add(kidId);
    const kidObj = objMap.get(kidId);
    if (!kidObj) continue;
    collectNameTreePairs(decodeRawLatin1(kidObj.bodyBytes), objMap, visited, pairs, keys);
  }
}

function readExistingEmbeddedPairs(
  namesDict: string,
  objMap: ReadonlyMap<number, ParsedIndirectObject>,
): { existingPairs: string; existingKeys: Set<string> } {
  const visited = new Set<number>();
  let efDict = "";
  const indEf = /\/EmbeddedFiles\s+(\d+)\s+\d+\s+R\b/.exec(namesDict);
  if (indEf?.[1]) {
    const rootEfId = Number.parseInt(indEf[1], 10);
    visited.add(rootEfId);
    const obj = objMap.get(rootEfId);
    efDict = obj ? decodeRawLatin1(obj.bodyBytes) : "";
  } else {
    const range = findBalancedDictRange(namesDict, "/EmbeddedFiles");
    efDict = range ? namesDict.slice(range.dictStart, range.dictEnd) : "";
  }
  const pairs: string[] = [];
  const existingKeys = new Set<string>();
  if (efDict) collectNameTreePairs(efDict, objMap, visited, pairs, existingKeys);
  return { existingPairs: pairs.join(" "), existingKeys };
}

function readExistingAfRefs(rawCat: string): string[] {
  const m = /\/AF\s*\[([^\]]*)\]/.exec(rawCat)?.[1] ?? "";
  return pdfReferenceStrings(m);
}

interface XrefEntry {
  id: number;
  off: number;
  generation: number;
}

function formatIncrementalXref(
  entries: XrefEntry[],
  nextId: number,
  rootRef: string,
  infoRef: string | undefined,
  prevXref: number,
  xrefOff: number,
): Uint8Array {
  entries.sort((a, b) => a.id - b.id);
  let xref = "xref\n";
  for (let i = 0; i < entries.length; ) {
    const startId = entries[i]?.id ?? 0;
    let j = i + 1;
    while (j < entries.length && entries[j]?.id === (entries[j - 1]?.id ?? 0) + 1) j += 1;
    xref += `${startId} ${j - i}\n`;
    for (let k = i; k < j; k++) {
      const entry = entries[k];
      const gen = String(entry.generation).padStart(5, "0");
      xref += `${String(entry.off).padStart(10, "0")} ${gen} n \n`;
    }
    i = j;
  }
  const prev = prevXref >= 0 ? ` /Prev ${prevXref}` : "";
  const info = infoRef ? ` /Info ${infoRef}` : "";
  xref += `trailer\n<< /Size ${nextId} /Root ${rootRef}${prev}${info} >>\nstartxref\n${xrefOff}\n%%EOF\n`;
  return UTF8_ENC.encode(xref);
}

/**
 * Appends PDF/A-3 Associated Files preserving existing Catalog `/Names` entries (e.g. `/Dests`),
 * existing `/EmbeddedFiles`, and existing `/AF` refs, rejecting duplicate file names (#801, #821).
 */
export function appendPdfA3Attachments(
  upgraded: Uint8Array,
  attachments: readonly PdfA3AttachmentInput[],
): Uint8Array {
  const tail = decodeTrailerTail(upgraded);
  const trailer = tail.slice(Math.max(0, tail.lastIndexOf("trailer")));
  const rootNum = Number.parseInt(/\/Root\s+(\d+)\s+\d+\s+R/.exec(trailer)?.[1] ?? "1", 10);
  assertPdfObjectNumber(rootNum);
  const objects = parseRewriteObjects(upgraded);
  const objMap = new Map<number, ParsedIndirectObject>();
  for (const o of objects) objMap.set(o.objectNumber, o);
  const maxExisting = objects.reduce((acc, o) => Math.max(acc, o.objectNumber), rootNum);
  // One stream and Filespec per attachment plus the new Names dictionary.
  assertPdfObjectNumber(maxExisting + attachments.length * 2 + 1);
  const prevXref = Number.parseInt([...tail.matchAll(/startxref\s+(\d+)/g)].pop()?.[1] ?? "-1", 10);

  const rootObj = objMap.get(rootNum);
  const info = objMap.get(Number(/\/Info\s+(\d+)\s+\d+\s+R/.exec(trailer)?.[1]));
  const infoRef = info ? `${info.objectNumber} ${info.generationNumber} R` : undefined;
  const rawCat = rootObj ? decodeRawLatin1(rootObj.bodyBytes).trim() : "<< /Type /Catalog >>";
  const prevNamesDict = readExistingNamesDict(rawCat, objMap);
  const { existingPairs, existingKeys } = readExistingEmbeddedPairs(prevNamesDict, objMap);
  const afRefs = readExistingAfRefs(rawCat);
  const seenNames = new Set(existingKeys);

  let nextId = maxExisting + 1;
  const chunks: Uint8Array[] = [upgraded];
  let offset = upgraded.byteLength;
  const push = (b: Uint8Array) => {
    chunks.push(b);
    offset += b.byteLength;
  };
  if (upgraded[upgraded.length - 1] !== 0x0a) push(UTF8_ENC.encode("\n"));

  const entries: XrefEntry[] = [];
  const addObj = (id: number, body: string, generation = 0) => {
    entries.push({ id, off: offset, generation });
    push(encodeRawLatin1(`${id} ${generation} obj\n${body}\nendobj\n`));
  };
  const addStream = (id: number, dict: string, data: Uint8Array) => {
    entries.push({ id, off: offset, generation: 0 });
    push(encodeRawLatin1(`${id} 0 obj\n${dict}\nstream\n`));
    push(data);
    push(encodeRawLatin1("\nendstream\nendobj\n"));
  };

  const newPairs: string[] = [];
  for (const att of attachments) {
    const keyEnc = encodePdfTextString(att.fileName);
    const asciiKey = escapeAsciiFallbackName(att.fileName);
    if (seenNames.has(keyEnc) || seenNames.has(asciiKey)) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Duplicate PDF/A-3 attachment name: "${att.fileName}".`,
      );
    }
    seenNames.add(keyEnc);
    const efId = nextId++;
    const fsId = nextId++;
    const mime = att.mimeType.replaceAll("/", "#2F");
    addStream(
      efId,
      `<< /Type /EmbeddedFile /Subtype /${mime} /Length ${att.bytes.byteLength} >>`,
      att.bytes,
    );
    const rel = att.relationship ?? "Unspecified";
    addObj(
      fsId,
      `<< /Type /Filespec /F ${asciiKey} /UF ${keyEnc} /AFRelationship /${rel} /EF << /F ${efId} 0 R /UF ${efId} 0 R >> >>`,
    );
    newPairs.push(`${keyEnc} ${fsId} 0 R`);
    afRefs.push(`${fsId} 0 R`);
  }

  const combinedPairs = [existingPairs, ...newPairs].filter(Boolean).join(" ");
  const namesWithoutEf = stripBalancedPdfDictEntry(prevNamesDict, "/EmbeddedFiles").text;
  const namesId = nextId++;
  addObj(
    namesId,
    namesWithoutEf.replace(/>>\s*$/, ` /EmbeddedFiles << /Names [${combinedPairs}] >> >>`),
  );
  const nextCat = stripBalancedPdfDictEntry(
    stripBalancedPdfDictEntry(rawCat, "/Names").text,
    "/AF",
  ).text.replace(/>>\s*$/, ` /Names ${namesId} 0 R /AF [${afRefs.join(" ")}] >>`);
  const rootGeneration = rootObj?.generationNumber ?? 0;
  addObj(rootNum, nextCat, rootGeneration);
  const rootRef = `${rootNum} ${rootGeneration} R`;
  chunks.push(formatIncrementalXref(entries, nextId, rootRef, infoRef, prevXref, offset));
  return concatBytes(chunks);
}
