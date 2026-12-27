import type { Annotation } from "./annotation-types.js";
import { VellumError } from "./errors.js";
import { decodeXmlEntities } from "./xml-entities.js";

const ANNOT_TAG_RE = /<([a-zA-Z][\w:-]*)(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/\1>)/g;
const ANNOTS_BLOCK_RE = /<annots(?:\s[^>]*)?>([\s\S]*?)<\/annots>/i;

function readAttr(attrs: string, name: string): string | null {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]+)"|'([^']+)')`).exec(attrs);
  const raw = m?.[1] ?? m?.[2];
  return raw !== undefined ? decodeXmlEntities(raw) : null;
}

/**
 * Filters an XFDF document to contain strictly the explicitly selected annotation IDs (#944).
 * Rejects empty selections, unknown IDs, and replies whose parent annotation is not selected.
 */
export function filterXfdfByAnnotationIds(
  xfdf: string,
  annotations: readonly Pick<Annotation, "id" | "inReplyTo">[],
  selectedIds: readonly string[],
): string {
  if (selectedIds.length === 0) {
    throw new VellumError("XFDF_IMPORT_FAILED", "Selected XFDF export requires at least one ID.");
  }
  const byId = new Map(annotations.map((a) => [a.id, a]));
  const selected = new Set<string>();
  for (const id of selectedIds) {
    if (!byId.has(id)) {
      throw new VellumError("XFDF_IMPORT_FAILED", `Unknown annotation ID for XFDF export: ${id}`);
    }
    selected.add(id);
  }
  for (const id of selected) {
    const parentId = byId.get(id)?.inReplyTo;
    if (parentId && !selected.has(parentId)) {
      throw new VellumError(
        "XFDF_IMPORT_FAILED",
        `Reply annotation "${id}" requires parent annotation "${parentId}" to be selected.`,
      );
    }
  }
  const block = ANNOTS_BLOCK_RE.exec(xfdf);
  if (!block || block.index === undefined) return xfdf;
  const inner = block[1] ?? "";
  const openEnd = block[0].indexOf(">") + 1;
  const kept: string[] = [];
  for (const m of inner.matchAll(ANNOT_TAG_RE)) {
    const attrs = m[2] ?? "";
    const id = readAttr(attrs, "name") ?? readAttr(attrs, "id");
    if (id && selected.has(id)) kept.push(m[0]);
  }
  const openTag = block[0].slice(0, openEnd);
  const replaced = `${openTag}${kept.join("\n")}</annots>`;
  return `${xfdf.slice(0, block.index)}${replaced}${xfdf.slice(block.index + block[0].length)}`;
}
