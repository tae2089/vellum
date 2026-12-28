import { expect, test } from "@playwright/test";
import { captureTable, openTable, paragraph } from "../docx-table-fixture";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX final view removes deleted paragraphs and merges across a deleted mark #2828", async ({
  page,
}, info) => {
  const pr = (id: number) => `<w:pPr><w:rPr><w:del w:id="${id}"/></w:rPr></w:pPr>`;
  const gone = `<w:p>${pr(1)}<w:del w:id="2"><w:r><w:delText>Gone</w:delText></w:r></w:del></w:p>`;
  const left = `<w:p>${pr(3)}<w:r><w:t xml:space="preserve">Left </w:t></w:r></w:p>`;
  await recordTextPaint(page);
  await openTable(
    page,
    paragraph("Reference one") + paragraph("Reference two") + gone + left + paragraph("right"),
  );
  const paint = await readTextPaint(page);
  const y = (label: string) => {
    const point = paint.find(({ text }) => text.trim() === label);
    expect(point).toBeDefined();
    return point?.y ?? 0;
  };
  const regular = y("Reference two") - y("Reference one");
  const afterDeleted = y("Left") - y("Reference two");
  expect(Math.abs(regular - afterDeleted)).toBeLessThan(2);
  expect(Math.abs(y("Left") - y("right"))).toBeLessThan(2);
  await captureTable(page, info, 2828);
});
