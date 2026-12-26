import { attachmentCatalog } from "./pdf-attachment-catalog.js";
import {
  attachmentFields,
  attachmentReference,
  attachmentValue,
  type PdfObjectMap,
} from "./pdf-attachment-values.js";
import { skipPdfValue } from "./pdf-dict-strip.js";

/** PDF name-tree keys can themselves contain spaces, brackets or reference-like text. */
function* arrayItems(array: string): Generator<string> {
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

  const queue: Array<{ branch: Branch; raw: string }> = [];
  const visited = new Set<string>();
  const files = new Set<number>();
  let inlineIndex = 0;
  const value = (raw?: string) => attachmentValue(raw, objects);
  const items = (raw?: string) => arrayItems(value(raw));

  function enqueue(branch: Branch, raw?: string) {
    if (!raw) return;
    const ref = attachmentReference(raw, objects);
    if (ref) {
      const key = `${branch}:${ref.objectNumber}`;
      if (visited.has(key)) return;
      visited.add(key);
    }
    queue.push({ branch, raw });
  }

  function enqueueArray(branch: Branch, raw?: string) {
    for (const child of items(raw)) enqueue(branch, child);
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

  function* names(dict: Fields) {
    let key = true;
    for (const item of items(dict.get("Names"))) {
      if (!key) yield* file(item);
      key = !key;
    }
    enqueueArray("names", dict.get("Kids"));
  }

  function enqueueXObjects(dict: Fields) {
    const resources = attachmentFields(value(dict.get("Resources")));
    const external = attachmentFields(value(resources.get("XObject")));
    for (const child of external.values()) enqueue("xobject", child);
  }

  function* visit(branch: Branch, raw: string) {
    const body = value(raw);
    if (branch === "structure" && body.startsWith("[")) {
      for (const kid of arrayItems(body)) enqueue("structure", kid);
      return;
    }
    const dict = attachmentFields(body);
    if (branch === "names") {
      yield* names(dict);
      return;
    }
    yield* associated(dict);
    switch (branch) {
      case "pages":
        enqueueArray("pages", dict.get("Kids"));
        enqueueArray("annotation", dict.get("Annots"));
        enqueueXObjects(dict);
        break;
      case "xobject":
        enqueueXObjects(dict);
        break;
      case "annotation":
        if (dict.get("Subtype") === "/FileAttachment") yield* file(dict.get("FS"));
        break;
      case "structure":
        enqueue("structure", dict.get("K"));
        break;
    }
  }

  const nameDict = attachmentFields(value(fields.get("Names")));
  enqueue("names", nameDict.get("EmbeddedFiles"));
  enqueue("pages", fields.get("Pages"));
  enqueue("structure", fields.get("StructTreeRoot"));
  yield* associated(fields);

  // An iterative walk also handles repeated Kids and cyclic indirect references.
  for (const { branch, raw } of queue) {
    yield* visit(branch, raw);
  }
}
