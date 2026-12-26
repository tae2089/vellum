import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { decodeXmlTextWithCdata } from "../docx/docx-xml-utils.js";
import { readZipEntryText, type ZipEntryMeta, type ZipReadBudget } from "../office-zip.js";
import { colIndexToLetters, parseCellRef } from "./xlsx-cols.js";
import { parseSheetRels } from "./xlsx-links.js";
import { unescapeOoxmlHex } from "./xlsx-rich-text.js";
import type { XlsxCell, XlsxSheet } from "./xlsx-types.js";

function parseCommentText(body: string): string {
  const textBlock = matchTagBlocks(body, "text")[0];
  if (!textBlock) return "";
  return matchTagBlocks(textBlock.body, "t")
    .map((t) => unescapeOoxmlHex(decodeXmlTextWithCdata(t.body)))
    .join("");
}

function applyCommentsXml(commentsXml: string, sheet: XlsxSheet): number {
  const authorsBlock = matchTagBlocks(commentsXml, "authors")[0];
  const authors = authorsBlock
    ? matchTagBlocks(authorsBlock.body, "author").map((a) =>
        unescapeOoxmlHex(decodeXmlTextWithCdata(a.body)).trim(),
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

function stripSheetPrefixForPrint(ref: string): string {
  const bang = ref.lastIndexOf("!");
  return (bang >= 0 ? ref.slice(bang + 1) : ref).replace(/\$/g, "").trim();
}

/** Parses `<rowBreaks>` manual horizontal breaks and workbook `_xlnm.Print_Area` (#1711). */
export function parseXlsxPrintSettings(
  wbXml: string,
  sheetIdx: number,
  sheetXml: string,
  sheet: XlsxSheet,
): void {
  const breaksBlock = matchTagBlocks(sheetXml, "rowBreaks")[0];
  if (breaksBlock) {
    const manual = matchTagBlocks(breaksBlock.body, "brk")
      .filter((b) => {
        const man = getXmlAttr(b.header, "man")?.toLowerCase();
        return man === "1" || man === "true";
      })
      .map((b) => Number.parseInt(getXmlAttr(b.header, "id") ?? "0", 10))
      .filter((n) => Number.isFinite(n) && n > 0)
      .sort((a, b) => a - b);
    if (manual.length > 0) sheet.manualRowBreaks = [...new Set(manual)];
  }
  for (const dn of matchTagBlocks(wbXml, "definedName")) {
    const name = getXmlAttr(dn.header, "name") ?? "";
    if (name.toLowerCase() !== "_xlnm.print_area") continue;
    const localId = getXmlAttr(dn.header, "localSheetId");
    if (localId !== null && Number.parseInt(localId, 10) !== sheetIdx) continue;
    const [a = "", b = a] = stripSheetPrefixForPrint(dn.body).split(":");
    if (!a) continue;
    const s = parseCellRef(a);
    const e = parseCellRef(b);
    sheet.printArea = {
      startRow: Math.min(s.row, e.row),
      startCol: Math.min(s.col, e.col),
      endRow: Math.max(s.row, e.row),
      endCol: Math.max(s.col, e.col),
    };
    break;
  }
}
