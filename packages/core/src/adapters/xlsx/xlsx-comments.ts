import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { readZipEntryText, type ZipEntryMeta, type ZipReadBudget } from "../office-zip.js";
import { colIndexToLetters, parseCellRef } from "./xlsx-cols.js";
import { parseSheetRels } from "./xlsx-links.js";
import { unescapeOoxmlHex } from "./xlsx-rich-text.js";
import type { XlsxCell, XlsxSheet } from "./xlsx-types.js";

function parseCommentText(body: string): string {
  const textBlock = matchTagBlocks(body, "text")[0];
  if (!textBlock) return "";
  return matchTagBlocks(textBlock.body, "t")
    .map((t) => unescapeOoxmlHex(decodeXmlEntities(t.body.replace(/<[^>]+>/g, ""))))
    .join("");
}

function applyCommentsXml(commentsXml: string, sheet: XlsxSheet): number {
  const authorsBlock = matchTagBlocks(commentsXml, "authors")[0];
  const authors = authorsBlock
    ? matchTagBlocks(authorsBlock.body, "author").map((a) =>
        unescapeOoxmlHex(decodeXmlEntities(a.body.replace(/<[^>]+>/g, ""))).trim(),
      )
    : [];
  let applied = 0;
  for (const cm of matchTagBlocks(commentsXml, "comment")) {
    const ref = getXmlAttr(cm.header, "ref");
    if (!ref) continue;
    const { row, col } = parseCellRef(ref);
    const authorIdx = Number.parseInt(getXmlAttr(cm.header, "authorId") ?? "0", 10);
    const author = authors[authorIdx] ?? "Author";
    const text = parseCommentText(cm.body);
    const key = `${row}:${col}`;
    const existing = sheet.cells.get(key);
    const cell: XlsxCell = existing ?? {
      row,
      col,
      ref: `${colIndexToLetters(col)}${row + 1}`,
      value: "",
      rawType: "s",
    };
    cell.comment = { author, text };
    sheet.cells.set(key, cell);
    sheet.rows = Math.max(sheet.rows, row + 1);
    sheet.cols = Math.max(sheet.cols, col + 1);
    applied += 1;
  }
  return applied;
}

/** Loads worksheet legacy `comments*.xml` notes and warns on unsupported `threadedComments` (#1603). */
export async function applyWorkbookSheetComments(
  bytes: Uint8Array,
  entries: readonly ZipEntryMeta[],
  sheetPath: string,
  sheet: XlsxSheet,
  warnings: string[],
  budget: ZipReadBudget,
): Promise<void> {
  const slash = sheetPath.lastIndexOf("/");
  const dir = slash >= 0 ? sheetPath.slice(0, slash) : "xl/worksheets";
  const file = slash >= 0 ? sheetPath.slice(slash + 1) : sheetPath;
  const relsPath = `${dir}/_rels/${file}.rels`.toLowerCase();
  const relsEntry = entries.find((e) => e.name.toLowerCase() === relsPath);
  if (!relsEntry) return;
  const relsXml = await readZipEntryText(bytes, relsEntry, { budget });
  const rels = parseSheetRels(relsXml, dir);
  let hasThreaded = false;
  for (const rel of matchTagBlocks(relsXml, "Relationship")) {
    const typeAttr = (getXmlAttr(rel.header, "Type") ?? "").toLowerCase();
    const id = getXmlAttr(rel.header, "Id");
    const target = id ? rels.get(id)?.toLowerCase() : undefined;
    if (!target) continue;
    if (typeAttr.includes("threadedcomment")) {
      hasThreaded = true;
      continue;
    }
    if (typeAttr.endsWith("/comments")) {
      const commentEntry = entries.find((e) => e.name.toLowerCase() === target);
      if (!commentEntry) continue;
      const xml = await readZipEntryText(bytes, commentEntry, { budget });
      applyCommentsXml(xml, sheet);
    }
  }
  if (hasThreaded) {
    warnings.push(`Sheet "${sheet.name}" contains threaded comments which are not yet supported.`);
  }
}
