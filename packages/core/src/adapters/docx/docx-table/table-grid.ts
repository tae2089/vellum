import type { LayoutLine } from "../docx-layout-types.js";
import { snapToGrid } from "../docx-page/doc-grid.js";
import type { DocxLineSpacing, DocxPageSetup } from "../docx-types.js";
import { matchTagBlocks, resolveToggle } from "../docx-xml.js";

/** A section whose table cells follow the document grid too. */
type TableGrid = DocxPageSetup & { tableGrid?: boolean };

/** `settings.xml` `w:compat/w:adjustLineHeightInTable`; without it cells ignore the grid. */
export function markTableGrid(settingsXml: string, setups: DocxPageSetup[]): void {
  const compat = matchTagBlocks(settingsXml, "w:compat")[0]?.body ?? "";
  if (!resolveToggle(compat, "w:adjustLineHeightInTable")) return;
  for (const setup of setups as TableGrid[]) setup.tableGrid = true;
}

type Laid = { lines: LayoutLine[]; totalHeight: number };

/** The laid lines of a cell paragraph on the grid rows, where the section asks for it (#3427). */
export function onTableGrid(
  laid: Laid,
  setup: DocxPageSetup | undefined,
  spacing: DocxLineSpacing | undefined,
): Laid {
  if (!(setup as TableGrid | undefined)?.tableGrid) return laid;
  let grown = 0;
  const lines = laid.lines.map((line) => {
    const height = snapToGrid(line.height, setup as DocxPageSetup, spacing);
    const moved = { ...line, y: line.y + grown, height };
    grown += height - line.height;
    return moved;
  });
  return { lines, totalHeight: laid.totalHeight + grown };
}
