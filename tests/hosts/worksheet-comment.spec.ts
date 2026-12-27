import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { mockPrinting, type PrintSnapshot } from "../e2e/mock-printing";

function workbook(sheet: string, files: Record<string, string>) {
  const entries = {
    "xl/workbook.xml":
      '<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/worksheets/sheet1.xml": sheet,
    ...files,
  };
  return {
    name: "review.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(
      buildStoredZip(
        Object.entries(entries).map(([name, body]) => ({
          name,
          data: new TextEncoder().encode(body),
        })),
      ),
    ),
  };
}

test("XLSX native comments leave cell values visible on screen and print #2392", async ({
  page: p,
}, info) => {
  await mockPrinting(p);
  await p.goto("/");
  const file = workbook(
    '<worksheet><sheetData><row r="2"><c r="A2" t="inlineStr"><is><t>사과</t></is></c></row><row r="30"><c r="C30" t="inlineStr"><is><t>메모 셀</t></is></c></row></sheetData></worksheet>',
    {
      "xl/worksheets/_rels/sheet1.xml.rels":
        '<Relationships><Relationship Id="r1" Target="../comments1.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments"/></Relationships>',
      "xl/comments1.xml":
        '<comments><authors><author>Test</author></authors><commentList><comment ref="A2" authorId="0"><text><t>Apple</t></text></comment><comment ref="C30" authorId="0"><text><t>Review</t></text></comment></commentList></comments>',
    },
  );
  await p.locator("#file-picker").setInputFiles(file);
  for (const [content, value] of [
    ["Apple", "사과"],
    ["Review", "메모 셀"],
  ]) {
    const note = p.locator(`.annot-item[title="${content}"]`);
    await expect(note).toBeVisible();
    await expect(p.locator(".text-layer")).toContainText(value);
    await expect(note).toHaveText("");
    expect(await note.evaluate((el) => el.clientWidth)).toBeLessThanOrEqual(13);
  }
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc-chromium")
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2392.png` });
  const snapshot = await p.evaluateHandle(() => ({
    frame: new Promise<Blob>((resolve) =>
      window.addEventListener(
        "test-print",
        (event) =>
          resolve(
            fetch((event as CustomEvent<PrintSnapshot>).detail.sources[0]).then((r) => r.blob()),
          ),
        { once: true },
      ),
    ),
  }));
  await p.locator('[data-action="print"]').click();
  const pixels = await snapshot.evaluate(async ({ frame }) => {
    const image = await createImageBitmap(await frame);
    const c = document.createElement("canvas");
    c.width = image.width;
    c.height = image.height;
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("No canvas");
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(0, 0, c.width, c.height);
    let yellow = 0,
      red = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] === 254 && data[i + 1] === 240 && data[i + 2] === 138) yellow++;
      if (data[i] === 220 && data[i + 1] === 38 && data[i + 2] === 38) red++;
    }
    return { yellow, red };
  });
  expect(pixels.yellow).toBe(0);
  expect(pixels.red).toBeGreaterThan(0);
});
