import { expect, type Page, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { evidence } from "./edit-fixture";

const alignments = [
  "",
  'horizontal="right"',
  'horizontal="justify" vertical="top"',
  'vertical="top" wrapText="1"',
  'textRotation="90" vertical="top" horizontal="center"',
  'textRotation="90" vertical="bottom" wrapText="1"',
  'textRotation="135" horizontal="right"',
  'textRotation="255" vertical="center" horizontal="center"',
  'textRotation="45" horizontal="center" vertical="center"',
];
const xf = (a: string) => `<xf fontId="1" applyAlignment="1"><alignment ${a}/></xf>`;
const cell = (ref: string, s: number, text: string) =>
  `<c r="${ref}" s="${s}" t="inlineStr"><is>${text}</is></c>`;
const plain = (text: string) => `<t>${text}</t>`;
const rich = `<r><rPr><b/><sz val="12"/></rPr><t xml:space="preserve">Rich bold start </t></r><r><rPr><sz val="18"/><color rgb="FFCC0000"/></rPr><t xml:space="preserve">larger red </t></r><r><rPr><u/><sz val="12"/></rPr><t>needle underlined</t></r>`;

const files = {
  "xl/workbook.xml":
    '<workbook><sheets><sheet name="Text" sheetId="1" r:id="r1"/></sheets></workbook>',
  "xl/_rels/workbook.xml.rels":
    '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
  "xl/styles.xml": `<styleSheet><fonts><font><sz val="11"/></font><font><u/><sz val="11"/></font></fonts><cellXfs><xf/>${alignments.map(xf).join("")}</cellXfs></styleSheet>`,
  "xl/worksheets/sheet1.xml": `<worksheet><cols><col min="1" max="5" width="16" customWidth="1"/></cols><sheetData>
<row r="1">${cell("A1", 1, plain("first"))}${cell("E1", 1, plain("Text of the last used column goes on into the blank page"))}</row>
<row r="2">${cell("D2", 2, plain("Right aligned text runs over the empty cells on its left"))}</row>
<row r="3">${cell("A3", 3, plain("Justified words wrap and fill every line but the last needle one"))}${cell("B3", 4, plain("Wrapped text holds the needle on some later line"))}${cell("C3", 4, rich)}</row>
<row r="4" ht="110" customHeight="1">${cell("A4", 5, plain("Top needle"))}${cell("B4", 6, plain("Turned text that wraps at the needle height"))}${cell("C4", 7, plain("Down needle"))}${cell("D4", 8, plain("STACK"))}${cell("E4", 9, plain("Slant needle"))}</row>
</sheetData></worksheet>`,
};

async function open(p: Page) {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "cell-text.xlsx",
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
  await expect(p.locator(".page-slot canvas").first()).toBeVisible();
}

/** Counts dark pixels in a page area given in layout units. */
function ink(p: Page, x: number, y: number, w: number, h: number) {
  return p
    .locator(".page-slot canvas")
    .first()
    .evaluate(
      (el: HTMLCanvasElement, [x, y, w, h]) => {
        const k = el.width / el.getBoundingClientRect().width;
        const area = [x, y, w, h].map((v) => Math.round(v * k));
        const data = el.getContext("2d")?.getImageData(area[0], area[1], area[2], area[3]).data;
        let count = 0;
        for (let i = 0; data && i < data.length; i += 4) if (data[i] < 90) count++;
        return count;
      },
      [x, y, w, h],
    );
}

test("XLSX text spills over empty cells and search marks it where it is drawn #2464 #2553 #2561", async ({
  page: p,
}) => {
  await open(p);
  // Past column E in row 1, and inside the empty C2.
  await expect.poll(() => ink(p, 660, 64, 100, 20)).toBeGreaterThan(20);
  expect(await ink(p, 300, 90, 90, 20)).toBeGreaterThan(20);

  await p.locator('[data-action="toggle-search"]').click();
  await p.locator(".search-input").fill("needle");
  await p.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
  const hits = p.locator(".page-slot .search-hit");
  await expect(hits).toHaveCount(7);
  const page = await p.locator(".page-slot canvas").first().boundingBox();
  const boxes = await hits.evaluateAll((els) =>
    els.map((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return { x, y, width, height };
    }),
  );
  if (!page) throw new Error("Missing page");
  // Wrapped cells: one text line high, below the first line.
  for (const box of boxes.slice(0, 3)) {
    expect(box.height).toBeLessThan(28);
    expect(box.y - page.y).toBeGreaterThan(125);
  }
  // A line turned by 90 degrees: a tall, narrow box.
  expect(boxes[3].height).toBeGreaterThan(boxes[3].width * 1.5);
  await evidence(p, 2464);
});
