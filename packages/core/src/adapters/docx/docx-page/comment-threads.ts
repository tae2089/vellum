import type { Annotation } from "../../../annotation-types.js";
import type { RandomAccessSource } from "../../../random-access-source.js";
import { openOfficeArchive } from "../../office-parse-limits.js";
import { createZipReadBudget, readZipEntryText, type ZipEntryMeta } from "../../office-zip.js";
import { readZipEntryFromSource } from "../../office-zip-stream.js";
import { getXmlAttr, matchTagBlocks } from "../docx-xml.js";

/**
 * Applies `commentsExtended.xml`: replies point at their comment and resolved comments are
 * completed. Comments are matched by the `w14:paraId` of their last paragraph (#2720).
 */
export function threadComments(
  annotations: Annotation[],
  commentsXml: string,
  extendedXml: string,
): Annotation[] {
  const byParagraph = new Map<string, Annotation>();
  for (const comment of matchTagBlocks(commentsXml, "w:comment")) {
    const id = `docx-comment-${getXmlAttr(comment.header, "w:id")}`;
    const paraId = [...comment.body.matchAll(/w14:paraId="([^"]+)"/g)].at(-1)?.[1];
    const annotation = annotations.find((a) => a.id === id);
    if (paraId && annotation) byParagraph.set(paraId, annotation);
  }
  for (const [, attrs = ""] of extendedXml.matchAll(/<w15:commentEx\b([^>]*)>/g)) {
    const annotation = byParagraph.get(getXmlAttr(attrs, "w15:paraId") ?? "");
    if (!annotation) continue;
    const parent = byParagraph.get(getXmlAttr(attrs, "w15:paraIdParent") ?? "");
    if (parent && parent !== annotation) {
      annotation.inReplyTo = parent.id;
      annotation.rect = parent.rect;
    }
    if (getXmlAttr(attrs, "w15:done") === "1") annotation.status = "completed";
  }
  return annotations;
}

/** Reads the two comment parts from the archive; the parsed comments keep their text. */
export async function readCommentThreads(
  bytes: Uint8Array,
  annotations: Annotation[],
): Promise<Annotation[]> {
  if (!annotations.length) return annotations;
  const { entries, budget } = openOfficeArchive(bytes, false);
  const read = async (name: string) => {
    const entry = entries.find((e) => e.name.toLowerCase() === name);
    return entry ? readZipEntryText(bytes, entry, { budget }) : "";
  };
  const extended = await read("word/commentsextended.xml");
  if (!extended) return annotations;
  return threadComments(annotations, await read("word/comments.xml"), extended);
}

/** Streaming variant reading comment XML parts directly via Central Directory offsets (#3985). */
export async function readCommentThreadsFromEntries(
  source: RandomAccessSource,
  entries: readonly ZipEntryMeta[],
  annotations: Annotation[],
): Promise<Annotation[]> {
  if (!annotations.length) return annotations;
  const budget = createZipReadBudget();
  const decoder = new TextDecoder("utf-8");
  const read = async (name: string) => {
    const entry = entries.find((e) => e.name.toLowerCase() === name);
    return entry ? decoder.decode(await readZipEntryFromSource(source, entry, { budget })) : "";
  };
  const extended = await read("word/commentsextended.xml");
  if (!extended) return annotations;
  return threadComments(annotations, await read("word/comments.xml"), extended);
}
