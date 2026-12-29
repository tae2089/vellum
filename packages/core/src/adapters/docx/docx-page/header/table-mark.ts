import { getXmlAttr, matchTagBlocks, parseTabStops } from "../../docx-xml.js";

/** A tab inside a cell; the row's own tabs separate the cells (#3709). */
export const CELL_TAB = "\uE00D";

/** Starts a new line inside a table cell. */
export const CELL_BREAK = "\uE00C";

const text = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;
const mark = (value: string) => text(`\uE00A${value}\uE00B`);

/** `side:color:size` for each visible border edge. */
export function edges(borders: string, sides: string[]): string[] {
  return sides.flatMap((side) => {
    const header = new RegExp(`<w:${side}\\b[^>]*>`).exec(borders)?.[0];
    if (!header || /w:val="(?:none|nil)"/.test(header)) return [];
    const color = /w:color="([0-9a-fA-F]{6})"/.exec(header)?.[1]?.toLowerCase() ?? "000000";
    const size = (Number(getXmlAttr(header, "w:sz")) || 4) / 8;
    return [`${side}:${color}:${size}`];
  });
}

const attrOf = (xml: string, tag: string, name: string) =>
  getXmlAttr(new RegExp(`<${tag}\\b[^>]*>`).exec(xml)?.[0] ?? "", name);

/** A side of `w:tcMar` or `w:tblCellMar`, in points. */
function margin(xml: string, sides: string[]): number | undefined {
  for (const side of sides) {
    const value = Number(attrOf(xml, `w:${side}`, "w:w") ?? Number.NaN);
    if (Number.isFinite(value) && value >= 0) return value / 20;
  }
  return undefined;
}

function cellVMerge(tcPr: string): string {
  const tag = /<w:vMerge\b[^>]*>/.exec(tcPr)?.[0];
  if (!tag) return "";
  return getXmlAttr(tag, "w:val") === "restart" ? "r" : "c";
}

/** `shading:left:right:vAlign:top:bottom:vMerge` of one cell (#3902). */
function cellSpec(tcPr: string, tableMargins: string): string {
  const own = matchTagBlocks(tcPr, "w:tcMar")[0]?.body ?? "";
  const side = (names: string[], fallback: number) =>
    margin(own, names) ?? margin(tableMargins, names) ?? fallback;
  const fill = attrOf(tcPr, "w:shd", "w:fill") ?? "";
  return [
    /^[0-9a-f]{6}$/i.test(fill) ? fill.toLowerCase() : "",
    side(["left", "start"], 5.4),
    side(["right", "end"], 5.4),
    attrOf(tcPr, "w:vAlign", "w:val") ?? "",
    side(["top"], 2),
    side(["bottom"], 2),
    cellVMerge(tcPr),
  ].join(":");
}

/** The `w:jc`, spacing and tab stops of a cell paragraph, ahead of its runs. */
function paragraphMark(body: string): string {
  const pPr = matchTagBlocks(body, "w:pPr")[0]?.body ?? "";
  const points = (name: string) => (Number(attrOf(pPr, "w:spacing", name)) || 0) / 20;
  const align = attrOf(pPr, "w:jc", "w:val") ?? "";
  const before = points("w:before");
  const after = points("w:after");
  const stops = (parseTabStops(pPr) ?? [])
    .filter((tab) => !tab.bar)
    .map((tab) => `${tab.align}@${tab.posPt}`)
    .join(";");
  return align || before || after || stops ? mark(`~${align}:${before}:${after}:${stops}`) : "";
}

function cellRuns(cell: string): string {
  return matchTagBlocks(cell, "w:p")
    .map(
      (paragraph) =>
        paragraphMark(paragraph.body) +
        matchTagBlocks(paragraph.body, "w:r")
          .map((run) => run.full.replace(/<w:p?tab\b[^>]*\/>/g, `<w:t>${CELL_TAB}</w:t>`))
          .join(""),
    )
    .join(text(CELL_BREAK));
}

function rowParagraph(row: string, grid: number[], lines: string[], margins: string): string {
  let column = 0;
  const cells = matchTagBlocks(row, "w:tc").map((cell) => {
    const tcPr = matchTagBlocks(cell.body, "w:tcPr")[0]?.body ?? "";
    const span = Math.max(1, Number(attrOf(tcPr, "w:gridSpan", "w:val")) || 1);
    const width = grid.slice(column, column + span).reduce((sum, w) => sum + w, 0) / 20;
    column += span;
    return { width, spec: cellSpec(tcPr, margins), runs: cellRuns(cell.body) };
  });
  let at = 0;
  const stops = cells.slice(0, -1).map((cell) => {
    at += cell.width * 20;
    return `<w:tab w:val="left" w:pos="${at}"/>`;
  });
  const widths = cells.map((cell) => cell.width).join(",");
  const specs = cells.map((cell) => cell.spec).join(",");
  const table = grid.length ? mark(`${widths}|${lines.join(",")}|${specs}`) : "";
  const runs = cells.map((cell) => cell.runs).join("<w:r><w:tab/></w:r>");
  return `<w:p><w:pPr><w:tabs>${stops.join("")}</w:tabs></w:pPr>${table}${runs}</w:p>`;
}

/** Each table row becomes a paragraph with a tab stop at the start of every cell (#3430). */
export function tableRows(table: string): string {
  const grid = [...table.matchAll(/<w:gridCol\b[^>]*w:w="(\d+)"/g)].map((m) => Number(m[1]));
  const borders = matchTagBlocks(table, "w:tblBorders")[0]?.body ?? "";
  const lines = edges(borders, ["top", "bottom", "left", "right", "insideH", "insideV"]);
  const margins = matchTagBlocks(table, "w:tblCellMar")[0]?.body ?? "";
  return matchTagBlocks(table, "w:tr")
    .map((row) => rowParagraph(row.body, grid, lines, margins))
    .join("");
}
