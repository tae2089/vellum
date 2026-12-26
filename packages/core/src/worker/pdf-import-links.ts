import { VellumError } from "../errors.js";
import {
  attachmentDictionary,
  attachmentFields,
  attachmentReference,
  attachmentValue,
  type PdfObjectMap,
} from "../pdf-attachment-values.js";
import { conversionMetadata, readClassicSource } from "../pdf-classic-xref.js";
import { skipPdfValue } from "../pdf-dict-strip.js";
import { hasPdfByteToken } from "../pdf-object-parser.js";
import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import { resolveOrderedPages } from "../searchable-pdf-writer.js";
import { rebuildWithUpdates } from "./pdf-merge-meta.js";
import { readLinkDestinations } from "./pdfium-link-targets.js";
import type { PdfiumModule } from "./pdfium-types.js";

type Mapping = { offset: number } | { selection: readonly number[] };
type Dictionary = Map<string, string>;

function dictionary(fields: Dictionary) {
  return `<< ${Array.from(fields, ([key, value]) => `/${key} ${value}`).join(" ")} >>`;
}

function annotations(page: Dictionary, objects: PdfObjectMap) {
  const array = attachmentValue(page.get("Annots"), objects);
  if (!array.startsWith("[") || !array.endsWith("]")) return [];
  const items = [];
  let i = 1;
  while (i < array.length - 1) {
    while (/\s/.test(array[i] ?? "")) i++;
    if (i >= array.length - 1) break;
    const end = skipPdfValue(array, i);
    if (end <= i || end >= array.length) {
      throw new VellumError("PAGE_OPERATION_FAILED", "Cannot read imported annotations.");
    }
    const value = array.slice(i, end);
    const ref = attachmentReference(value, objects);
    const fields = attachmentFields(ref ? attachmentDictionary(ref) : value);
    items.push({ value, id: ref?.objectNumber, fields });
    i = end;
  }
  return items;
}

function pageMapping(mapping: Mapping) {
  if ("offset" in mapping) {
    return {
      start: mapping.offset,
      original: (i: number) => i - mapping.offset,
      target: (i: number) => i + mapping.offset,
    };
  }
  const positions = new Map<number, number>();
  for (const [index, page] of mapping.selection.entries()) {
    if (!positions.has(page)) positions.set(page, index);
  }
  return {
    start: 0,
    original: (i: number) => mapping.selection[i],
    target: (i: number) => positions.get(i),
  };
}

function updateLink(fields: Dictionary, destination: string, viaAction: boolean) {
  fields.delete("A");
  fields.delete("Dest");
  if (viaAction) fields.set("A", `<< /S /GoTo /D ${destination} >>`);
  else fields.set("Dest", destination);
  return dictionary(fields);
}

function restoreTargets(
  links: ReturnType<typeof annotations>,
  targets: ReturnType<typeof readLinkDestinations>,
  remap: (index: number) => number | undefined,
  getDestination: (index: number) => ReturnType<PdfObjectMap["get"]>,
  modify: (id: number, value: string) => void,
  outcome?: { omittedLinks: boolean },
) {
  if (targets.length !== links.length) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Imported links differ from the source page.");
  }
  let updatePage = false;
  for (const [j, target] of targets.entries()) {
    if (!target) continue;
    const { pageIndex, view, viaAction } = target;
    const newIndex = remap(pageIndex);
    const link = links[j];
    if (newIndex === undefined) {
      if (outcome) outcome.omittedLinks = true;
      link.value = "";
      updatePage = true;
      continue;
    }
    const destination = getDestination(newIndex);
    if (!destination)
      throw new VellumError("PAGE_OPERATION_FAILED", "Missing imported link destination.");
    const ref = `[${destination.objectNumber} ${destination.generationNumber} R ${view}]`;
    const updated = updateLink(link.fields, ref, viaAction);
    if (link.id !== undefined) modify(link.id, updated);
    else {
      link.value = updated;
      updatePage = true;
    }
  }
  return updatePage;
}

/**
 * PDFium imports the link annotations in order but may omit destinations
 * pointing at pages it has not imported yet. Resolve targets while the source
 * handle is still live, after every output page has an object number.
 */
export function restoreImportedLinks(
  bytes: Uint8Array,
  pdfium: PdfiumModule,
  sourceDoc: number,
  mapping: Mapping,
  outcome?: { omittedLinks: boolean },
): Uint8Array {
  if (!hasPdfByteToken(bytes, "/Link")) return bytes;
  const { objects, fields } = readClassicSource(bytes);
  const byId = new Map(objects.map((o) => [o.objectNumber, o]));
  const root = attachmentReference(fields.get("Root"), byId);
  if (!root || fields.has("Encrypt")) return bytes;
  const bodies = new Map<number, string>();
  for (const obj of objects) {
    // The tree needs only dictionaries and indirect arrays of child pages.
    const dict = attachmentDictionary(obj);
    if (dict) bodies.set(obj.objectNumber, dict);
    else if (hasPdfByteToken(obj.bodyBytes, "["))
      bodies.set(obj.objectNumber, decodeRawLatin1(obj.bodyBytes).trim());
  }
  const pages = resolveOrderedPages(root.objectNumber, bodies);
  const map = pageMapping(mapping);
  const changed = new Set<number>();
  const modify = (id: number, value: string) => {
    bodies.set(id, value);
    changed.add(id);
  };
  for (let i = map.start; i < pages.length; i++) {
    const { dictBody, objNum } = pages[i];
    const page = attachmentFields(dictBody);
    const items = annotations(page, byId);
    const links = items.filter((item) => item.fields.get("Subtype") === "/Link");
    if (!links.length) continue;
    const targets = readLinkDestinations(pdfium, sourceDoc, map.original(i));
    const updatePage = restoreTargets(
      links,
      targets,
      map.target,
      (index) => byId.get(pages[index]?.objNum),
      modify,
      outcome,
    );
    if (updatePage) {
      page.set(
        "Annots",
        `[${items
          .map((item) => item.value)
          .filter(Boolean)
          .join(" ")}]`,
      );
      modify(objNum, dictionary(page));
    }
  }
  if (!changed.size) return bytes;
  const { infoRef, idArray } = conversionMetadata(fields, objects);
  return rebuildWithUpdates(objects, bodies, changed, root.objectNumber, infoRef, idArray);
}
