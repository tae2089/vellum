import { documentWarnings } from "../../document-warnings.js";
import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { XLSX_MAX_COLS, XLSX_MAX_ROWS } from "../office-limits.js";
import { parseCellRef } from "./xlsx-cols.js";
import {
  hasMissingHeaderPictures,
  readXlsxHeaderFooter,
  type XlsxHeaderFooter,
} from "./xlsx-page/header-footer.js";
import { XLSX_NORMAL_SIDE_MARGIN_INCHES, xlsxPaperStock } from "./xlsx-page/print-paper-stock.js";
import { parseXlsxDefinedNames } from "./xlsx-range-ref.js";
import type { XlsxPrintRange, XlsxPrintSettings, XlsxSheet } from "./xlsx-types.js";

const PRINT_AREA_RE = /^([a-z]{0,3})(\d{0,7})(?::([a-z]{0,3})(\d{0,7}))?$/i;

const ordered = (a: number, b: number): [number, number] => [Math.min(a, b), Math.max(a, b)];

/** Parses one area such as `Sheet1!$A$5:$B$12`, `$A:$B` or `$1:$2`. */
function parsePrintArea(ref: string): XlsxPrintRange | null {
  if ((ref.match(/'/g)?.length ?? 0) % 2 !== 0) return null;
  const m = PRINT_AREA_RE.exec(ref.slice(ref.lastIndexOf("!") + 1).replace(/[$\s]/g, ""));
  if (!m) return null;
  const [, colA = "", rowA = "", colB = colA, rowB = rowA] = m;
  if (Boolean(colA) !== Boolean(colB) || Boolean(rowA) !== Boolean(rowB)) return null;
  const area: XlsxPrintRange = {};
  if (colA && colB) {
    const cols = ordered(parseCellRef(`${colA}1`).col, parseCellRef(`${colB}1`).col);
    if (cols[1] >= XLSX_MAX_COLS) return null;
    area.cols = cols;
  }
  if (rowA && rowB) {
    const rows = ordered(Number(rowA) - 1, Number(rowB) - 1);
    if (rows[0] < 0 || rows[1] >= XLSX_MAX_ROWS) return null;
    area.rows = rows;
  }
  return area.cols || area.rows ? area : null;
}

/** Splits a reference list on the commas that are not part of a quoted sheet name. */
function splitPrintRefs(list: string): string[] {
  const refs: string[] = [];
  let inQuote = false;
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i] === "'") inQuote = !inQuote;
    if (list[i] === "," && !inQuote) {
      if (i > start) refs.push(list.slice(start, i));
      start = i + 1;
    }
  }
  if (start < list.length) refs.push(list.slice(start));
  return refs;
}

function parsePrintAreas(refs: string[]): XlsxPrintRange[] {
  return refs.map(parsePrintArea).filter((area): area is XlsxPrintRange => area !== null);
}

function printRefOwner(ref: string): string | undefined {
  const bang = ref.lastIndexOf("!");
  return bang < 0
    ? undefined
    : ref.slice(0, bang).trim().replace(/^'|'$/g, "").replaceAll("''", "'");
}

/** Reads a built-in name that belongs to this sheet, or to the whole workbook. */
function builtInName(
  names: ReadonlyMap<string, string>,
  sheetName: string,
  name: string,
): string | undefined {
  const local = names.get(`${sheetName}!${name}`.toLowerCase());
  if (local !== undefined) return local;
  const shared = names.get(`!${name}`);
  const owner = shared === undefined ? undefined : printRefOwner(shared);
  return owner === undefined || owner.toLowerCase() === sheetName.toLowerCase()
    ? shared
    : undefined;
}

function printTitleRefs(names: ReadonlyMap<string, string>, sheetName: string): string[] {
  const sheetKey = sheetName.toLowerCase();
  const local = names.get(`${sheetKey}!_xlnm.print_titles`);
  if (local !== undefined) return splitPrintRefs(local);
  return splitPrintRefs(names.get("!_xlnm.print_titles") ?? "").filter(
    (ref) => printRefOwner(ref)?.toLowerCase() === sheetKey,
  );
}

function manualBreaks(sheetXml: string, tag: "rowBreaks" | "colBreaks"): number[] | undefined {
  const ids = matchTagBlocks(matchTagBlocks(sheetXml, tag)[0]?.body ?? "", "brk")
    .filter((b) => isOn(getXmlAttr(b.header, "man")))
    .map((b) => Number.parseInt(getXmlAttr(b.header, "id") ?? "0", 10))
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);
  return ids.length > 0 ? [...new Set(ids)] : undefined;
}

/** Saved custom views carry their own print settings, which do not apply to the sheet itself. */
function withoutCustomViews(sheetXml: string): string {
  if (!sheetXml.includes("customSheetViews")) return sheetXml;
  return sheetXml.replace(
    /<(\w+:)?customSheetViews\b[^>]*>[\s\S]*?<\/(\w+:)?customSheetViews>/g,
    "",
  );
}

const isOn = (value: string | null | undefined) => /^(?:1|true)$/i.test(value ?? "");

function printScaleSettings(setup: string, sheetXml: string): Partial<XlsxPrintSettings> {
  const props = sheetXml.includes("pageSetUpPr")
    ? (matchTagBlocks(sheetXml, "pageSetUpPr")[0]?.header ?? "")
    : "";
  if (isOn(getXmlAttr(props, "fitToPage"))) {
    const count = (key: string) => {
      const value = getXmlAttr(setup, key);
      if (!value || !/^\d+$/.test(value)) return 1;
      const number = Number(value);
      return Number.isSafeInteger(number) ? number : 1;
    };
    return { fitToPages: { width: count("fitToWidth"), height: count("fitToHeight") } };
  }
  const scale = Number(getXmlAttr(setup, "scale"));
  return Number.isInteger(scale) && scale >= 10 && scale <= 400 ? { scale: scale / 100 } : {};
}

function printSizeSettings(setup: string, sheetXml: string): Partial<XlsxPrintSettings> {
  const scale = printScaleSettings(setup, sheetXml);
  const margins = sheetXml.includes("pageMargins")
    ? matchTagBlocks(sheetXml, "pageMargins")[0]?.header
    : undefined;
  if (!margins) return scale;
  const inches = (side: string) => {
    const value = Number(getXmlAttr(margins, side));
    return Number.isFinite(value) ? Math.max(0, value) : 0;
  };
  return {
    ...scale,
    margins: {
      left: inches("left"),
      right: inches("right"),
      top: inches("top"),
      bottom: inches("bottom"),
    },
  };
}

function titleAndOptionSettings(
  titles: XlsxPrintRange[],
  sheetXml: string,
): Partial<XlsxPrintSettings> {
  const options = matchTagBlocks(sheetXml, "printOptions")[0]?.header ?? "";
  const titleRows = titles.find((t) => t.rows && !t.cols)?.rows;
  const titleCols = titles.find((t) => t.cols && !t.rows)?.cols;
  // Gridlines print only when both flags are on; `gridLinesSet` is on unless the file clears it.
  const gridLinesSet = getXmlAttr(options, "gridLinesSet");
  return {
    ...(titleRows ? { titleRows } : {}),
    ...(titleCols ? { titleCols } : {}),
    ...(isOn(getXmlAttr(options, "headings")) ? { headings: true } : {}),
    ...(isOn(getXmlAttr(options, "gridLines")) && (!gridLinesSet || isOn(gridLinesSet))
      ? { gridLines: true }
      : {}),
  };
}

/** Excel's "Normal" margins, so that a header has room when the file states none. */
const NORMAL_MARGINS = {
  left: XLSX_NORMAL_SIDE_MARGIN_INCHES,
  right: XLSX_NORMAL_SIDE_MARGIN_INCHES,
  top: 0.75,
  bottom: 0.75,
};

function headerFooterSettings(
  setup: string,
  sheetXml: string,
  warnings: string[],
  themeSlots: readonly string[],
  pictures: XlsxHeaderFooter["pictures"],
): Partial<XlsxPrintSettings> {
  const saved = readXlsxHeaderFooter(sheetXml);
  if (!saved) return {};
  const headerFooter = { ...saved, themeSlots, ...(pictures ? { pictures } : {}) };
  if (
    hasMissingHeaderPictures(headerFooter) &&
    !warnings.includes(documentWarnings.xlsxHeaderFooter)
  ) {
    warnings.push(documentWarnings.xlsxHeaderFooter);
  }
  const first = Number.parseInt(getXmlAttr(setup, "firstPageNumber") ?? "", 10);
  const fixed = isOn(getXmlAttr(setup, "useFirstPageNumber")) && Number.isFinite(first);
  return { headerFooter, ...(fixed ? { firstPageNumber: first } : {}) };
}

/** Reads page breaks, the print area, print titles and print options (#1711, #2470-#2472, #2551). */
export function parseXlsxPrintSettings(
  wbXml: string,
  sourceXml: string,
  sheet: XlsxSheet,
  warnings: string[],
  themeSlots: readonly string[] = [],
  pictures?: XlsxHeaderFooter["pictures"],
): void {
  const sheetXml = withoutCustomViews(sourceXml);
  const rowBreaks = manualBreaks(sheetXml, "rowBreaks");
  if (rowBreaks) sheet.manualRowBreaks = rowBreaks;
  const colBreaks = manualBreaks(sheetXml, "colBreaks");
  if (colBreaks) sheet.manualColBreaks = colBreaks;

  const names = parseXlsxDefinedNames(wbXml);
  const areaList = builtInName(names, sheet.name, "_xlnm.print_area");
  const areaRefs = splitPrintRefs(areaList ?? "");
  const areas = parsePrintAreas(areaRefs);
  if (
    areaList &&
    (!areas.length || areas.length < areaRefs.length) &&
    !warnings.includes(documentWarnings.xlsxPrintArea)
  ) {
    warnings.push(documentWarnings.xlsxPrintArea);
  }
  const area = areas.at(-1);
  if (area) {
    const [startRow, endRow] = area.rows ?? [0, XLSX_MAX_ROWS - 1];
    const [startCol, endCol] = area.cols ?? [0, XLSX_MAX_COLS - 1];
    sheet.printArea = { startRow, startCol, endRow, endCol };
  }
  const pageSetup = matchTagBlocks(sheetXml, "pageSetup")[0]?.header ?? "";
  const orientation = getXmlAttr(pageSetup, "orientation");
  const paperSize = xlsxPaperStock(getXmlAttr(pageSetup, "paperSize"));
  const titles = parsePrintAreas(printTitleRefs(names, sheet.name));
  const headerFooter = headerFooterSettings(pageSetup, sheetXml, warnings, themeSlots, pictures);
  sheet.printSettings = {
    ...titleAndOptionSettings(titles, sheetXml),
    ...(headerFooter.headerFooter ? { margins: NORMAL_MARGINS } : {}),
    ...printSizeSettings(pageSetup, sheetXml),
    ...headerFooter,
    ...(areas.length > 1 ? { areas } : {}),
    ...(areas.length === 1 && area?.cols ? { cols: area.cols } : {}),
    ...(getXmlAttr(pageSetup, "pageOrder") === "overThenDown" ? { overThenDown: true } : {}),
    ...(orientation === "landscape" || orientation === "portrait" ? { orientation } : {}),
    ...(paperSize ? { paperSize } : {}),
  };
}
