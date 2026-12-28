import type { LayoutCell, LayoutLine } from "../../src/adapters/docx/docx-layout.js";
import { layoutDocxTable } from "../../src/adapters/docx/docx-table-layout.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";

/**
 * Lays a table out on 400pt wide pages. Every `w:t` in a cell becomes one 10pt
 * tall line; pages are `pageHeight` tall with no margins.
 */
export function layoutRows(tableXml: string, pageHeight = 800) {
  const table = parseDocxTable(tableXml, (xml) =>
    (xml.match(/<w:t>[^<]*<\/w:t>/g) ?? [""]).map((text) => ({
      kind: "paragraph",
      runs: [],
      headingLevel: null,
      align: "left",
      styleId: text.replace(/<[^>]+>/g, ""),
      indentLeft: 0,
      spaceBefore: 0,
      spaceAfter: 0,
    })),
  );
  const pages: Array<{ cells: LayoutCell[]; lines: LayoutLine[] }> = [{ cells: [], lines: [] }];
  let y = 0;
  layoutDocxTable(table, {
    startX: 0,
    contentWidth: 400,
    marginTop: 0,
    bottomLimit: pageHeight,
    getY: () => y,
    setY: (next) => {
      y = next;
    },
    newPage: () => {
      pages.push({ cells: [], lines: [] });
      y = 0;
    },
    pushCell: (cell) => pages.at(-1)?.cells.push(cell),
    recordLines: (lines) => pages.at(-1)?.lines.push(...lines),
    layoutParagraph: (para, x, top) => ({
      lines: [{ x, y: top, width: 10, height: 10, align: "left", runs: [], joinBefore: "" }],
      totalHeight: para.styleId === "" ? 10 : 10,
    }),
  });
  return { table, pages, end: y };
}

export const xmlCell = (text = "", tcPr = "") =>
  `<w:tc><w:tcPr>${tcPr}</w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
export const xmlTable = (rows: string, grid: number[] = [], tblPr = "") =>
  `<w:tbl><w:tblPr>${tblPr}</w:tblPr><w:tblGrid>${grid.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>${rows}</w:tbl>`;
