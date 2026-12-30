import type { Annotation } from "../../annotation-types.js";
import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { decodeXmlTextWithCdata } from "../docx/docx-xml-utils.js";
import type { ZipEntryMeta, ZipReadBudget } from "../office-zip.js";
import { type PptxCommentPosition, placePptxComments } from "./pptx-comment-positions.js";
import { getCachedZipXml } from "./pptx-style-cache.js";

type ReadPart = (path: string) => Promise<string>;

export function relatedPart(
  xml: string,
  rels: ReadonlyMap<string, string>,
  type: string,
): string | undefined {
  for (const rel of matchTagBlocks(xml, "Relationship")) {
    const id = getXmlAttr(rel.header, "Id");
    if (!id || getXmlAttr(rel.header, "TargetMode")?.toLowerCase() === "external") continue;
    const target = rels.get(id);
    const kind = getXmlAttr(rel.header, "Type");
    if (
      kind?.endsWith(`/${type}`) ||
      (!kind && type === "comments" && target?.toLowerCase().startsWith("ppt/comments/"))
    )
      return target;
  }
  return undefined;
}

export async function readCommentAuthors(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  budget: ZipReadBudget,
  cache: Map<string, string>,
  xml: string,
  rels: ReadonlyMap<string, string>,
): Promise<Map<string, string>> {
  const path = relatedPart(xml, rels, "commentAuthors") ?? "ppt/commentAuthors.xml";
  const raw = await getCachedZipXml(bytes, entries, path, cache, budget);
  const authors = new Map<string, string>();
  for (const author of matchTagBlocks(raw, "p:cmAuthor")) {
    const id = getXmlAttr(author.header, "id");
    const name = getXmlAttr(author.header, "name") ?? getXmlAttr(author.header, "initials");
    if (id && name) authors.set(id, name);
  }
  return authors;
}

export async function readSlideComments(
  readPart: ReadPart,
  relsXml: string,
  rels: ReadonlyMap<string, string>,
  authors: ReadonlyMap<string, string>,
  pageIndex: number,
  size: { width: number; height: number },
): Promise<Annotation[]> {
  const path = relatedPart(relsXml, rels, "comments");
  if (!path) return [];
  const notes: Omit<Annotation, "rect">[] = [];
  const positions: PptxCommentPosition[] = [];
  const raw = await readPart(path);
  for (const cm of matchTagBlocks(raw, "p:cm")) {
    const contents = decodeXmlTextWithCdata(
      matchTagBlocks(cm.body, "p:text")[0]?.body ?? "",
    ).trim();
    if (!contents) continue;
    const authorId = getXmlAttr(cm.header, "authorId");
    const pos = matchTagBlocks(cm.body, "p:pos")[0]?.header ?? "";
    positions.push({ x: coordinate(pos, "x", size.width), y: coordinate(pos, "y", size.height) });
    notes.push({
      id: `pptx-comment-${pageIndex}-${notes.length}`,
      pageIndex,
      author: authors.get(authorId ?? "") ?? null,
      createdAt: getXmlAttr(cm.header, "dt"),
      color: { r: 245, g: 158, b: 11, a: 255 },
      kind: { type: "note", contents },
    });
  }
  return placePptxComments(positions).map((rect, i) => ({ ...notes[i], rect }));
}

function coordinate(header: string, axis: string, extent: number): number | undefined {
  const raw = getXmlAttr(header, axis)?.trim();
  const pt = raw ? Number(raw) / 8 : Number.NaN;
  return Number.isFinite(pt) && extent > 0 ? Math.max(0, Math.min(0.95, pt / extent)) : undefined;
}
