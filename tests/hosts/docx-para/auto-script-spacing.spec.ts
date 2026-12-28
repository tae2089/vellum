import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX inserts default script gaps but respects autoSpaceDE/DN off #2548", async ({
  page,
}, info) => {
  const row = (off: boolean) =>
    `<w:p><w:pPr>${off ? '<w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/>' : ""}</w:pPr><w:r><w:rPr><w:sz w:val="52"/></w:rPr><w:t>한글English한글123한글</w:t></w:r><w:r><w:t> |</w:t></w:r></w:p>`;
  await recordTextPaint(page);
  await openTable(page, row(false) + row(true));
  const paint = (await readTextPaint(page)).filter(({ text }) => text.trim() === "|");
  const markers = [...new Map(paint.map((point) => [point.y, point])).values()];
  expect(markers).toHaveLength(2);
  expect((markers[0]?.x ?? 0) - (markers[1]?.x ?? 0)).toBeCloseTo(26, 0);
  await captureTable(page, info, 2548);
});
