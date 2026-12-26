import { VellumError } from "./errors.js";
import { attachmentArrayItems } from "./pdf-attachment-paths.js";
import { attachmentFields, attachmentReference, attachmentValue } from "./pdf-attachment-values.js";
import { assertPdfObjectNumber, parseRewriteObjects } from "./pdf-classic-xref.js";
import { concatBytes } from "./pdf-crypto.js";
import { stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";
import type { ParsedIndirectObject } from "./pdf-object-parser.js";
import { stripPdfComments } from "./pdf-page-tree-parse.js";
import {
  decodeRawLatin1,
  decodeTrailerTail,
  encodePdfTextString,
  encodeRawLatin1,
  hasNonAsciiText,
} from "./pdf-raw-latin1.js";
import { pdfReferencePairs, pdfReferenceStrings } from "./pdf-reference-scan.js";
import { checkPdfDepth, PdfTraversal } from "./pdf-traversal.js";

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
  const catalog = attachmentFields(rawCat);
  const names = attachmentValue(catalog.get("Names"), objMap);
  return names.startsWith("<<") ? names : "<< >>";
}

/** Visit /Kids in name-tree order. An indirect array is storage, not another level. */
function* nameArrays(root: string, objMap: ReadonlyMap<number, ParsedIndirectObject>) {
  const traversal = new PdfTraversal();
  const value = (raw?: string) => attachmentValue(raw, objMap);
  const stack: Iterator<string>[] = [[root].values()];
  while (stack.length) {
    const current = stack[stack.length - 1].next();
    if (current.done) {
      stack.pop();
      continue;
    }
    const raw = current.value;
    const ref = attachmentReference(raw, objMap);
    if (ref) {
      if (!traversal.enter(ref.objectNumber, stack.length)) continue;
    } else {
      if (!raw.startsWith("<<")) continue;
      checkPdfDepth(stack.length);
    }
    const node = attachmentFields(value(raw));
    if (node.has("Names")) yield value(node.get("Names"));
    if (node.has("Kids")) stack.push(attachmentArrayItems(value(node.get("Kids"))));
  }
}

function readExistingEmbeddedPairs(
  namesDict: string,
  objMap: ReadonlyMap<number, ParsedIndirectObject>,
): { existingPairs: string; existingKeys: Set<string> } {
  const pairs: string[] = [];
  const existingKeys = new Set<string>();
  const root = attachmentFields(namesDict).get("EmbeddedFiles") ?? "";
  for (const names of nameArrays(root, objMap)) {
    if (!names.startsWith("[") || !names.endsWith("]")) continue;
    const entries = names.slice(1, -1).trim();
    if (entries) pairs.push(entries);
    for (const { key } of pdfReferencePairs(entries)) {
      if (key.startsWith("(") || key.startsWith("<")) existingKeys.add(key);
    }
  }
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
  const rawCat = rootObj
    ? stripPdfComments(decodeRawLatin1(rootObj.bodyBytes)).trim()
    : "<< /Type /Catalog >>";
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
