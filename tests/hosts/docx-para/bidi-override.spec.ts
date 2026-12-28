import { expect, test } from "@playwright/test";
import { captureTable, openTable, paragraph } from "../docx-table-fixture";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX forces right-to-left order within the override but not outside #2601", async ({
  page,
}, info) => {
  const override =
    '<w:p><w:r><w:t>Prefix: </w:t></w:r><w:bdo w:val="rtl"><w:r><w:t>abc</w:t></w:r><w:r><w:rPr><w:color w:val="960000"/></w:rPr><w:t>def</w:t></w:r></w:bdo><w:r><w:t> :suffix</w:t></w:r></w:p>';
  await recordTextPaint(page);
  await openTable(page, override + paragraph("Control: abcdef"));
  const paint = await readTextPaint(page);
  const abc = paint.find(({ text }) => text === "\u202eabc\u202c");
  const def = paint.find(({ text }) => text === "\u202edef\u202c");
  expect(abc).toBeDefined();
  expect(def).toBeDefined();
  expect((def?.x ?? 0) + (def?.width ?? 0)).toBeCloseTo(abc?.x ?? 0, 0);
  expect(paint.some(({ text }) => text === " :suffix")).toBe(true);
  await captureTable(page, info, 2601);
});
