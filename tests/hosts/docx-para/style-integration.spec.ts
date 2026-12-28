import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { openDocxParts, readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX positions tabs inherited from the paragraph style #2761", async ({ page }, info) => {
  const styles =
    '<w:styles><w:style w:type="paragraph" w:styleId="TabStyle"><w:pPr><w:tabs><w:tab w:val="left" w:pos="1800" w:leader="dot"/></w:tabs></w:pPr></w:style></w:styles>';
  const row = (label: string, pPr: string) =>
    `<w:p><w:pPr>${pPr}</w:pPr><w:r><w:t>${label}</w:t><w:tab/><w:t>${label} result</w:t></w:r></w:p>`;
  await recordTextPaint(page);
  await openDocxParts(
    page,
    row("Direct", '<w:tabs><w:tab w:val="left" w:pos="1800" w:leader="dot"/></w:tabs>') +
      row("Style", '<w:pStyle w:val="TabStyle"/>'),
    { "word/styles.xml": styles },
  );
  const paint = await readTextPaint(page);
  const direct = paint.find(({ text }) => text === "Direct result");
  const inherited = paint.find(({ text }) => text === "Style result");
  expect(direct).toBeDefined();
  expect(inherited).toBeDefined();
  expect(Math.abs((direct?.x ?? 0) - (inherited?.x ?? 0))).toBeLessThan(2);
  expect(
    paint.some(({ text, y }) => /^\.{3,}$/.test(text) && Math.abs(y - (inherited?.y ?? 0)) < 2),
  ).toBe(true);
  await captureTable(page, info, 2761);
});

test("DOCX hides text from a character style and shows a direct clear #2760", async ({
  page,
}, info) => {
  const styles =
    '<w:styles><w:style w:type="character" w:styleId="Quiet"><w:rPr><w:vanish/></w:rPr></w:style></w:styles>';
  const row = (label: string, direct = "") =>
    `<w:p><w:r><w:rPr><w:rStyle w:val="Quiet"/>${direct}</w:rPr><w:t>${label}</w:t></w:r></w:p>`;
  await recordTextPaint(page);
  await openDocxParts(
    page,
    row("Hidden style") + row("Visible override", '<w:vanish w:val="0"/>'),
    { "word/styles.xml": styles },
  );
  const paint = await readTextPaint(page);
  expect(paint.map(({ text }) => text)).toContain("Visible override");
  expect(paint.map(({ text }) => text)).not.toContain("Hidden style");
  await captureTable(page, info, 2760);
});
