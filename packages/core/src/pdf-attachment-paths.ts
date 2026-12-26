import { attachmentCatalog } from "./pdf-attachment-catalog.js";
import {
  attachmentFields,
  attachmentReference,
  attachmentValue,
  type PdfObjectMap,
} from "./pdf-attachment-values.js";
import { skipPdfValue } from "./pdf-dict-strip.js";
import { skipSpaceOrComments } from "./pdf-object-bounds.js";
import { checkPdfDepth, PdfTraversal } from "./pdf-traversal.js";

/** PDF name-tree keys can themselves contain spaces, brackets or reference-like text. */
export function* attachmentArrayItems(array: string): Generator<string> {
  if (!array.startsWith("[")) return;
  let index = 1;
  while (index < array.length - 1) {
    const end = skipPdfValue(array, index);
    if (end <= index) break;
    const item = array.slice(index, end).trim();
    if (item) yield item;
    index = end;
  }
}

type Branch = "names" | "pages" | "annotation" | "structure" | "xobject";
type Fields = ReadonlyMap<string, string>;
interface LinkedFileSpec {
  dictionary: string;
  key: string;
}

/**
 * Resolve only the current catalog's attachment paths. Never treat a Filespec
 * left behind by an edit or a dictionary inside an embedded file as a link.
 */
export function* linkedFileSpecs(
  bytes: Uint8Array,
  objects: PdfObjectMap,
): Generator<LinkedFileSpec> {
  const fields = attachmentCatalog(bytes, objects);
  if (!fields) return;

  const queue: Array<{ branch: Branch; raw: string; depth: number }> = [];
  const traversal = new PdfTraversal();
  const files = new Set<number>();
  let inlineIndex = 0;
  const value = (raw?: string) => attachmentValue(raw, objects);
  const items = (raw?: string) => attachmentArrayItems(value(raw));

  function enqueue(branch: Branch, raw: string | undefined, depth: number) {
    if (!raw) return;
    const ref = attachmentReference(raw, objects);
    if (ref) {
      if (!traversal.enter(`${branch}:${ref.objectNumber}`, depth)) return;
    } else {
      if (!raw.startsWith("<<") && !raw.startsWith("[")) return;
      checkPdfDepth(depth);
    }
    queue.push({ branch, raw, depth });
  }

  function enqueueArray(branch: Branch, raw: string | undefined, depth: number) {
    for (const child of items(raw)) enqueue(branch, child, depth);
  }

  function* file(raw?: string) {
    const ref = attachmentReference(raw, objects);
    if (ref) {
      if (files.has(ref.objectNumber)) return;
      files.add(ref.objectNumber);
    }
    const dictionary = value(raw);
    if (!dictionary.startsWith("<<")) return;
    const key = ref ? `fs-${ref.objectNumber}-${ref.generationNumber}` : `inline-${++inlineIndex}`;
    yield { dictionary, key };
  }

  function* associated(dict: Fields) {
    for (const entry of items(dict.get("AF"))) yield* file(entry);
  }

  function* names(dict: Fields, depth: number) {
    let key = true;
    for (const item of items(dict.get("Names"))) {
      if (!key) yield* file(item);
      key = !key;
    }
    enqueueArray("names", dict.get("Kids"), depth + 1);
  }

  function enqueueXObjects(dict: Fields, depth: number) {
    const resources = attachmentFields(value(dict.get("Resources")));
    const external = attachmentFields(value(resources.get("XObject")));
    for (const child of external.values()) enqueue("xobject", child, depth);
  }

  function enqueueStructureKid(raw: string | undefined, depth: number) {
    if (!raw) return;
    // /K arrays store siblings at one level. Numeric marked-content IDs are
    // not child nodes, even when indirect. Resolve the kind before charging depth.
    const bytes = attachmentReference(raw, objects)?.bodyBytes;
    const first = bytes ? bytes[skipSpaceOrComments(bytes, 0)] : raw.charCodeAt(0);
    if (first === 0x5b) enqueue("structure", raw, depth);
    if (first === 0x3c) enqueue("structure", raw, depth + 1);
  }

  function* visit(branch: Branch, raw: string, depth: number) {
    const body = value(raw);
    if (branch === "structure" && body.startsWith("[")) {
      for (const kid of attachmentArrayItems(body)) enqueueStructureKid(kid, depth);
      return;
    }
    const dict = attachmentFields(body);
    if (branch === "names") {
      yield* names(dict, depth);
      return;
    }
    yield* associated(dict);
    switch (branch) {
      case "pages":
        enqueueArray("pages", dict.get("Kids"), depth + 1);
        // Annotations and Form XObjects are not levels of the page tree.
        enqueueArray("annotation", dict.get("Annots"), 1);
        enqueueXObjects(dict, 1);
        break;
      case "xobject":
        enqueueXObjects(dict, depth + 1);
        break;
      case "annotation":
        if (dict.get("Subtype") === "/FileAttachment") yield* file(dict.get("FS"));
        break;
      case "structure":
        enqueueStructureKid(dict.get("K"), depth);
        break;
    }
  }

  const nameDict = attachmentFields(value(fields.get("Names")));
  enqueue("names", nameDict.get("EmbeddedFiles"), 1);
  enqueue("pages", fields.get("Pages"), 1);
  enqueue("structure", fields.get("StructTreeRoot"), 1);
  yield* associated(fields);

  // An iterative walk also handles repeated Kids and cyclic indirect references.
  for (const { branch, raw, depth } of queue) {
    yield* visit(branch, raw, depth);
  }
}
