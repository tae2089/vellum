import { VellumError } from "./errors.js";
import { attachmentArrayItems } from "./pdf-attachment-paths.js";
import { attachmentReference, attachmentValue } from "./pdf-attachment-values.js";
import {
  assertPdfObjectNumber,
  buildClassicTrailer,
  conversionMetadata,
  readPdfForRewrite,
} from "./pdf-classic-xref.js";
import { joinPdfEdit, PdfEditBudget } from "./pdf-edit-budget.js";
import { namedPdfFields, rewritePdfEntries } from "./pdf-name-entries.js";
import type { ParsedIndirectObject } from "./pdf-object-parser.js";
import { stripPdfComments } from "./pdf-page-tree-parse.js";
import {
  decodeRawLatin1,
  encodePdfTextString,
  encodeRawLatin1,
  hasNonAsciiText,
} from "./pdf-raw-latin1.js";
import { pdfReferencePairs } from "./pdf-reference-scan.js";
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

function invalidTree(): never {
  throw new VellumError(
    "PAGE_OPERATION_FAILED",
    "Cannot preserve the existing PDF attachment name tree.",
  );
}

function updateArchiveDictionary(text: string, updates: ReadonlyMap<string, string>) {
  const append = Array.from(updates, ([key, value]) => `/${key} ${value}`).join(" ");
  return rewritePdfEntries(
    text,
    ({ depth, key }) => (depth === 1 && updates.has(key) ? "" : undefined),
    append,
  );
}

function readExistingNamesDict(
  rawCat: string,
  objMap: ReadonlyMap<number, ParsedIndirectObject>,
): string {
  const catalog = namedPdfFields(rawCat);
  const names = attachmentValue(catalog.get("Names"), objMap);
  if (!names || names === "null") return "<< >>";
  if (!names.startsWith("<<")) invalidTree();
  return names;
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
      checkPdfDepth(stack.length);
    }
    const dictionary = value(raw);
    if (!dictionary.startsWith("<<")) invalidTree();
    const node = namedPdfFields(dictionary);
    if (node.has("Names")) yield value(node.get("Names"));
    if (node.has("Kids")) {
      const kids = value(node.get("Kids"));
      if (!kids.startsWith("[") || !kids.endsWith("]")) invalidTree();
      stack.push(attachmentArrayItems(kids));
    }
  }
}

function readExistingEmbeddedPairs(
  namesDict: string,
  objMap: ReadonlyMap<number, ParsedIndirectObject>,
  budget: PdfEditBudget,
): { existingPairs: string; existingKeys: Set<string> } {
  const pairs: string[] = [];
  const existingKeys = new Set<string>();
  const root = namedPdfFields(namesDict).get("EmbeddedFiles") ?? "";
  if (!root || root === "null") return { existingPairs: "", existingKeys };
  for (const names of nameArrays(root, objMap)) {
    if (!names.startsWith("[") || !names.endsWith("]")) invalidTree();
    const entries = names.slice(1, -1).trim();
    budget.retain(entries);
    if (entries) pairs.push(entries);
    for (const { key } of pdfReferencePairs(entries)) {
      if (key.startsWith("(") || key.startsWith("<")) existingKeys.add(key);
    }
  }
  return { existingPairs: pairs.join(" "), existingKeys };
}

/**
 * Appends PDF/A-3 Associated Files preserving existing Catalog `/Names` entries (e.g. `/Dests`),
 * existing `/EmbeddedFiles`, and existing `/AF` refs, rejecting duplicate file names (#801, #821).
 */
export function appendPdfA3Attachments(
  upgraded: Uint8Array,
  attachments: readonly PdfA3AttachmentInput[],
): Uint8Array {
  const { objects, fields, prevXref } = readPdfForRewrite(upgraded);
  const rootNum = Number.parseInt(fields.get("Root") ?? "1", 10);
  assertPdfObjectNumber(rootNum);
  const objMap = new Map<number, ParsedIndirectObject>();
  for (const o of objects) objMap.set(o.objectNumber, o);
  const maxExisting = objects.reduce((acc, o) => Math.max(acc, o.objectNumber), rootNum);
  // One stream and Filespec per attachment plus the new Names dictionary.
  assertPdfObjectNumber(maxExisting + attachments.length * 2 + 1);
  const rootObj = objMap.get(rootNum);
  if (!rootObj) invalidTree();
  const rawCat = stripPdfComments(decodeRawLatin1(rootObj.bodyBytes)).trim();
  const prevNamesDict = readExistingNamesDict(rawCat, objMap);
  const budget = new PdfEditBudget(upgraded.length, attachments.length);
  const { existingPairs, existingKeys } = readExistingEmbeddedPairs(prevNamesDict, objMap, budget);
  const af = attachmentValue(namedPdfFields(rawCat).get("AF"), objMap);
  if (af && af !== "null" && (!af.startsWith("[") || !af.endsWith("]"))) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Cannot preserve the associated file array.");
  }
  const afRefs = Array.from(attachmentArrayItems(af));
  const seenNames = new Set(existingKeys);

  let nextId = maxExisting + 1;
  const chunks: Uint8Array[] = [upgraded];
  let offset = upgraded.byteLength;
  const push = (b: Uint8Array) => {
    chunks.push(b);
    offset += b.byteLength;
  };
  if (upgraded[upgraded.length - 1] !== 0x0a) push(UTF8_ENC.encode("\n"));

  const offsets = new Map<number, number>();
  const generations = new Map<number, number>();
  const addObj = (id: number, body: string, generation = 0) => {
    offsets.set(id, offset);
    generations.set(id, generation);
    push(encodeRawLatin1(`${id} ${generation} obj\n${body}\nendobj\n`));
  };
  const addStream = (id: number, dict: string, data: Uint8Array) => {
    offsets.set(id, offset);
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
  const namesId = nextId++;
  // The embedded-file pairs were accounted for as the tree was visited.
  budget.retain(updateArchiveDictionary(prevNamesDict, new Map([["EmbeddedFiles", "<<>>"]])));
  const nextNames = updateArchiveDictionary(
    prevNamesDict,
    new Map([["EmbeddedFiles", `<< /Names [${combinedPairs}] >>`]]),
  );
  addObj(namesId, nextNames);
  const nextCat = updateArchiveDictionary(
    rawCat,
    new Map([
      ["Names", `${namesId} 0 R`],
      ["AF", `[${afRefs.join(" ")}]`],
    ]),
  );
  budget.retain(nextCat);
  const rootGeneration = rootObj.generationNumber;
  addObj(rootNum, nextCat, rootGeneration);
  const rootRef = `${rootNum} ${rootGeneration} R`;
  chunks.push(
    buildClassicTrailer(offsets, generations, offset, {
      size: nextId,
      rootRef,
      prevXref,
      ...conversionMetadata(fields, objects),
    }),
  );
  return joinPdfEdit(chunks);
}
