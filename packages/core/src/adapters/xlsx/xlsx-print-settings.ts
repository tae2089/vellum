import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { parseCellRef } from "./xlsx-cols.js";
import type { XlsxSheet } from "./xlsx-types.js";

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
