import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { evidence } from "./edit-fixture";

const files = {
  "xl/workbook.xml":
    '<workbook><sheets><sheet name="Alignment" sheetId="1" r:id="r1"/></sheets></workbook>',
  "xl/_rels/workbook.xml.rels":
    '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
  "xl/styles.xml": `<styleSheet><fonts>${["CC0000", "008800", "0000CC"].map((c) => `<font><color rgb="FF${c}"/><sz val="14"/></font>`).join("")}</fonts>
 <cellXfs><xf/>${["distributed", "fill", "centerContinuous"].map((a, i) => `<xf fontId="${i}" applyAlignment="1"><alignment horizontal="${a}"/></xf>`).join("")}</cellXfs></styleSheet>`,
  "xl/worksheets/sheet1.xml": `<worksheet><cols><col min="1" max="3" width="22"/></cols><sheetData>
 <row r="1"><c r="A1" s="1" t="str"><v>HH</v></c></row>
 <row r="2"><c r="A2" s="2" t="str"><v>H</v></c></row>
 <row r="3"><c r="A3" s="3" t="str"><v>H</v></c><c r="B3" s="3"/><c r="C3" s="3"/></row>
 </sheetData></worksheet>`,
};

test("XLSX distributes, fills and centers across three cells #2400", async ({ page: p }) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "align.xlsx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(
      buildStoredZip(
        Object.entries(files).map(([name, data]) => ({
          name,
          data: new TextEncoder().encode(data),
        })),
      ),
    ),
  });
  const canvas = p.locator(".page-slot canvas").first();
  await expect(canvas).toBeVisible();
  await expect
    .poll(() =>
      canvas.evaluate((el: HTMLCanvasElement) => {
        const pixels = el.getContext("2d")?.getImageData(0, 0, el.width, el.height).data ?? [];
        const colors = [new Set<number>(), new Set<number>(), new Set<number>()];
        for (let i = 0; i < pixels.length; i += 4) {
          const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
          const x = (i / 4) % el.width;
          if (r > Math.max(g, b) + 85) colors[0].add(x);
          if (g > Math.max(r, b) + 65) colors[1].add(x);
          if (b > Math.max(r, g) + 85) colors[2].add(x);
        }
        const [red, green, blue] = colors;
        const span = Math.max(...red) - Math.min(...red);
        return [
          span > 55,
          green.size > red.size * 2,
          blue.size > 0 && Math.min(...blue) > Math.max(...red) + span * 0.3,
        ];
      }),
    )
    .toEqual([true, true, true]);
  await evidence(p, 2400);
});
