import {
  attachmentDictionary,
  attachmentFields,
  attachmentReference,
  attachmentValue,
  type PdfObjectMap,
} from "../pdf-attachment-values.js";
import { readIncrementalSource } from "../pdf-classic-xref.js";
import { updateDictionary } from "../pdf-edit-array.js";
import { layerArray, readPdfLayers } from "../pdf-layer-reader.js";
import { appendIncrementalObjectUpdate } from "../pdf-layer-writer.js";
import { findCatalogObjNumAcrossXref } from "../pdf-objstm.js";
import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import { pdfReferenceStrings } from "../pdf-reference-scan.js";
import { PdfToolObjects } from "../pdf-tool-objects.js";
import { checkPdfDepth, PdfTraversal } from "../pdf-traversal.js";
import { resolveOrderedPages } from "../searchable-pdf-writer.js";

type Mapping = { offset: number } | { selection: readonly number[] };

function pages(root: number, objects: PdfObjectMap) {
  const bodies = new Map<number, string>();
  for (const [id, obj] of objects) {
    const dict = attachmentDictionary(obj);
    if (dict) bodies.set(id, dict);
    else if (obj.bodyBytes[0] === 0x5b) bodies.set(id, decodeRawLatin1(obj.bodyBytes));
  }
  return resolveOrderedPages(root, bodies);
}

// PDFium renumbers imported objects but retains the resource keys. Match corresponding
// page resources, not layer names (different layers may have identical labels).
function importedGroups(source: PdfObjectMap, dest: PdfObjectMap) {
  const ids = new Map<number, Set<string>>();
  const visited = new PdfTraversal();

  function pair(from: string | undefined, to: string | undefined, depth: number) {
    if (!from || !to) return;
    checkPdfDepth(depth);
    const a = attachmentReference(from, source);
    const b = attachmentReference(to, dest);
    if (b && !visited.enter(b.objectNumber, depth)) return;
    const left = attachmentValue(from, source);
    const right = attachmentValue(to, dest);
    if (left.startsWith("[") && right.startsWith("[")) {
      const refs = pdfReferenceStrings(right);
      for (const [i, ref] of pdfReferenceStrings(left).entries()) pair(ref, refs[i], depth + 1);
      return;
    }
    const fields = attachmentFields(left);
    const targets = attachmentFields(right);
    if (a && b && fields.get("Type") === "/OCG" && targets.get("Type") === "/OCG") {
      const refs = ids.get(a.objectNumber) ?? new Set<string>();
      refs.add(`${b.objectNumber} ${b.generationNumber} R`);
      ids.set(a.objectNumber, refs);
      return;
    }
    pairEntries(fields, targets, depth);
  }
  function pairEntries(fields: Map<string, string>, targets: Map<string, string>, depth: number) {
    for (const key of ["OC", "OCGs", "Resources"])
      pair(fields.get(key), targets.get(key), depth + 1);
    for (const key of ["Properties", "XObject"]) {
      const entries = attachmentFields(attachmentValue(fields.get(key), source));
      const mapped = attachmentFields(attachmentValue(targets.get(key), dest));
      for (const [name, ref] of entries) pair(ref, mapped.get(name), depth + 1);
    }
  }
  return { ids, pair };
}

function append(dict: string, key: string, refs: string[], objects: PdfObjectMap) {
  const array = layerArray(attachmentFields(dict).get(key), objects);
  const contents = [array.slice(1, -1), ...refs].filter(Boolean).join(" ");
  return updateDictionary(dict, new Map([[key, `[${contents}]`]]));
}

/** Page import copies OCG objects without importing their catalog registration or defaults. */
export function restoreImportedLayers(bytes: Uint8Array, original: Uint8Array, mapping: Mapping) {
  const input = new PdfToolObjects(original);
  const layers = readPdfLayers(input);
  const source = input.forToken("/OCGs");
  if (!layers.length || !source) return bytes;
  const srcRoot = findCatalogObjNumAcrossXref(original, [...source.values()]);
  if (srcRoot === null) return bytes;
  const result = readIncrementalSource(bytes);
  const dest = new Map(result.objects.map((o) => [o.objectNumber, o]));
  const root = dest.get(result.rootObjNum);
  if (!root) return bytes;
  const srcPages = pages(srcRoot, source);
  const destPages = pages(result.rootObjNum, dest);
  const { ids, pair } = importedGroups(source, dest);
  const start = "offset" in mapping ? mapping.offset : 0;
  for (let i = start; i < destPages.length; i++) {
    const src = srcPages["selection" in mapping ? mapping.selection[i] : i - start];
    const dst = destPages[i];
    if (!src) continue;
    pair(src.inheritedResources, dst.inheritedResources, 1);
    pair(
      attachmentFields(src.dictBody).get("Annots"),
      attachmentFields(dst.dictBody).get("Annots"),
      1,
    );
  }
  const added = layers.flatMap((l) =>
    [...(ids.get(l.objNum) ?? [])].map((ref) => ({ ref, visible: l.visible })),
  );
  if (!added.length) return bytes;

  const catalog = attachmentDictionary(root);
  const updated = addGroups(catalog, added, dest);
  return appendIncrementalObjectUpdate(
    bytes,
    root.objectNumber,
    root.generationNumber,
    updated,
    result,
  );
}

function addGroups(
  catalog: string,
  added: { ref: string; visible: boolean }[],
  dest: PdfObjectMap,
) {
  const value = (dict: string, key: string) =>
    attachmentValue(attachmentFields(dict).get(key), dest) || "<<>>";
  let props = value(catalog, "OCProperties");
  let defaults = value(props, "D");
  const all = added.map((a) => a.ref);
  const existing = layerArray(attachmentFields(props).get("OCGs"), dest);
  if (existing && !attachmentFields(defaults).has("Order")) {
    defaults = updateDictionary(defaults, new Map([["Order", existing]]));
  }
  props = append(props, "OCGs", all, dest);
  defaults = append(defaults, "Order", all, dest);
  for (const visible of [true, false]) {
    const refs = added.filter((a) => a.visible === visible).map((a) => a.ref);
    if (refs.length) defaults = append(defaults, visible ? "ON" : "OFF", refs, dest);
  }
  props = updateDictionary(props, new Map([["D", defaults]]));
  return updateDictionary(catalog, new Map([["OCProperties", props]]));
}
