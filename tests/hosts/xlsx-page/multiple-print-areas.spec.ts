import { expect, test } from "@playwright/test";
import { openStyledSheet } from "../xlsx-style-fixture";
import { printFromToolbar, showPrintProof } from "./print-proof";

const styles =
  '<fonts><font/><font><color rgb="FF0000DF"/><sz val="18"/></font><font><color rgb="FF008000"/><sz val="18"/></font><font><color rgb="FFD00000"/><sz val="18"/></font></fonts>' +
  '<fills><fill/></fills><borders><border/></borders><cellXfs><xf fontId="0"/><xf fontId="1"/><xf fontId="2"/><xf fontId="3"/></cellXfs>';
const cell = (ref: string, text: string, style: number) =>
  `<c r="${ref}" s="${style}" t="inlineStr"><is><t>${text}</t></is></c>`;

test("XLSX prints both disconnected areas on separate pages without the surrounding cells #4256", async ({
  page,
}) => {
  await showPrintProof(page);
  const names =
    '<definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">Styles!$A$1:$B$2,Styles!$D$8:$E$9</definedName></definedNames>';
  const rows =
    `<row r="1">${cell("A1", "First", 1)}${cell("C1", "Outside", 3)}</row>` +
    `<row r="5">${cell("B5", "Gap", 3)}</row>` +
    `<row r="8">${cell("C8", "Outside", 3)}${cell("D8", "Second", 2)}</row>` +
    `<row r="9">${cell("E9", "Last", 2)}</row>`;
  await openStyledSheet(page, styles, `<sheetData>${rows}</sheetData>`, names);
  const pages = await printFromToolbar(page);
  await expect(pages).toHaveCount(2);
  const colors = await pages.evaluateAll((all) => {
    const dominant = (r: number, g: number, b: number) => {
      if (r > g + 40 && r > b + 40) return 0;
      if (g > r + 40 && g > b + 40) return 1;
      if (b > r + 40 && b > g + 40) return 2;
      return -1;
    };
    return (all as HTMLCanvasElement[]).map((canvas) => {
      const data = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height).data;
      const seen = [false, false, false];
      if (!data) throw new Error("Print bitmap has no drawing context");
      for (let i = 0; i < data.length; i += 4) {
        const index = dominant(data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0);
        if (index >= 0) seen[index] = true;
      }
      return seen;
    });
  });
  expect(colors).toEqual([
    [false, false, true],
    [false, true, false],
  ]);
});
