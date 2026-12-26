import { VellumError } from "./errors.js";
import { findPdfEntry, pdfDictionaryEntries } from "./pdf-attachment-values.js";
import { editDictionary, updateDictionary } from "./pdf-edit-array.js";
import { pdfNameBytes } from "./pdf-name-entries.js";
import type { EditablePageEntry, EditablePdfContext, PageResources } from "./pdf-page-tree.js";

interface Fonts {
  id: number | null;
  dict: string;
}

interface ResourceEdit {
  dict: string;
  fontKey: string;
  fonts: Fonts;
  sharedId?: number;
}

export function pickBatesFontName(used: ReadonlySet<string>): string {
  if (!used.has("VBates")) return "VBates";
  let i = 1;
  while (used.has(`VBates${i}`)) i++;
  return `VBates${i}`;
}

function readFonts(
  raw: string | undefined,
  objects: ReadonlyMap<number, string>,
  cache: Map<number, Fonts>,
  used: Set<string>,
): Fonts {
  const ref = raw && /^(\d+)\s+\d+\s+R$/.exec(raw);
  const id = ref ? Number(ref[1]) : null;
  if (id !== null) {
    const existing = cache.get(id);
    if (existing) return existing;
  }
  const text = id === null ? (raw ?? "null") : (objects.get(id) ?? "");
  const fonts =
    text.trim() === "null" ? { id: null, dict: "<< >>" } : { id, dict: editDictionary(text) };
  for (const entry of pdfDictionaryEntries(fonts.dict)) used.add(pdfNameBytes(entry.name));
  if (id !== null) cache.set(id, fonts);
  return fonts;
}

/** Resource descriptors are shared within this page tree only. Distinct
 * resources may also reference the same indirect Font dictionary. */
export function prepareBatesFonts(ctx: Pick<EditablePdfContext, "pages" | "objMap">) {
  const used = new Set<string>();
  const byId = new Map<number, Fonts>();
  const edits = new Map<PageResources, ResourceEdit>();
  for (const { resources } of ctx.pages) {
    if (edits.has(resources)) continue;
    const dict = editDictionary(resources.dict);
    const field = findPdfEntry(dict, "Font");
    const fonts = readFonts(field?.value, ctx.objMap, byId, used);
    edits.set(resources, { dict, fontKey: field?.name ?? "Font", fonts });
  }

  const fontName = pickBatesFontName(used);
  function inject(
    entry: EditablePageEntry,
    fontId: number,
    updated: Map<number, string>,
    addShared: (dict: string) => number,
  ) {
    const page = editDictionary(ctx.objMap.get(entry.objNum) ?? "");
    const { resources, inherited } = entry;
    const edit = edits.get(resources);
    if (!edit) throw new VellumError("PAGE_OPERATION_FAILED", "Missing Bates page resources.");
    const { fonts, dict, fontKey } = edit;
    const target = fonts.id ?? resources.id;
    if (target !== null && updated.has(target)) return page;
    if (edit.sharedId === undefined) {
      // The name is absent from every dictionary, so appending cannot
      // overwrite a font. No second scan through the font entries is needed.
      const merged = `${fonts.dict.slice(0, -2).trimEnd()} /${fontName} ${fontId} 0 R >>`;
      if (fonts.id !== null) {
        updated.set(fonts.id, merged);
        return page;
      }
      const next = updateDictionary(dict, new Map([[fontKey, merged]]));
      if (resources.id !== null) {
        updated.set(resources.id, next);
        return page;
      }
      if (!inherited) return updateDictionary(page, new Map([[entry.resourceKey, next]]));
      edit.sharedId = addShared(next);
    }
    return updateDictionary(page, new Map([[entry.resourceKey, `${edit.sharedId} 0 R`]]));
  }
  return { fontName, inject };
}
