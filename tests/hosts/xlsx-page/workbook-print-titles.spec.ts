import { expect, test } from "@playwright/test";
import { documentWarnings } from "../../../packages/core/src/document-warnings.js";
import { openStyledSheet } from "../xlsx-style-fixture";
import { printFromToolbar, showPrintProof } from "./print-proof";

const styles =
  '<fonts><font/><font><color rgb="FF0000DF"/><sz val="22"/></font><font><color rgb="FF008000"/><sz val="22"/></font><font><color rgb="FFD00000"/><sz val="22"/></font></fonts>' +
  '<fills><fill/></fills><borders><border/></borders><cellXfs><xf fontId="0"/><xf fontId="1"/><xf fontId="2"/><xf fontId="3"/></cellXfs>';
const cell = (ref: string, text: string, style: number) =>
  `<c r="${ref}" s="${style}" t="inlineStr"><is><t>${text}</t></is></c>`;

test("XLSX repeats workbook titles in each valid print area and reports the invalid ranges", async ({
  page,
}) => {
  await showPrintProof(page);
  const names =
    '<definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">Styles!$D$8:$E$9,Styles!$XFE$1:$XFF$2,Styles!$D$12:$E$13,Styles!$A$0:$B$2</definedName>' +
    '<definedName name="_xlnm.Print_Titles">Styles!$1:$2,Styles!$A:$B</definedName></definedNames>';
  const rows =
    `<row r="1" ht="32" customHeight="1">${cell("D1", "Row title", 1)}</row>` +
    `<row r="8" ht="32" customHeight="1">${cell("A8", "Column title", 2)}${cell("D8", "First area", 3)}</row>` +
    `<row r="12" ht="32" customHeight="1">${cell("A12", "Column title", 2)}${cell("D12", "Second area", 3)}</row>`;
  const columns = '<cols><col min="1" max="5" width="22" customWidth="1"/></cols>';
  await openStyledSheet(page, styles, `${columns}<sheetData>${rows}</sheetData>`, names);
  await page.getByTestId("document-warnings-toggle").click();
  await expect(page.getByTestId("document-warnings-list")).toContainText(
    documentWarnings.xlsxPrintArea,
  );
  const pages = await printFromToolbar(page);
  await expect(pages).toHaveCount(2);
  const colors = await pages.evaluateAll((canvases) =>
    (canvases as HTMLCanvasElement[]).map((canvas) => {
      const pixels = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height).data;
      if (!pixels) throw new Error("Print bitmap has no drawing context");
      const seen = [false, false, false];
      for (let i = 0; i < pixels.length; i += 4) {
        for (let channel = 0; channel < 3; channel++) {
          const value = pixels[i + channel] ?? 0;
          const otherA = pixels[i + ((channel + 1) % 3)] ?? 0;
          const otherB = pixels[i + ((channel + 2) % 3)] ?? 0;
          seen[channel] ||= value > Math.max(otherA, otherB) + 40;
        }
      }
      return seen;
    }),
  );
  expect(colors).toEqual([
    [true, true, true],
    [true, true, true],
  ]);
});
