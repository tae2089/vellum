import { expect, test } from "@playwright/test";
import { captureTable, openTable, paragraph } from "../docx-table-fixture";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX oversized text on an exact line keeps clear of the following line #2875", async ({
  page,
}, info) => {
  const exact =
    '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr><w:r><w:rPr><w:sz w:val="48"/></w:rPr><w:t>Large letters</w:t></w:r></w:p>';
  const next =
    '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="600" w:lineRule="atLeast"/></w:pPr><w:r><w:t>Readable next line</w:t></w:r></w:p>';
  await recordTextPaint(page);
  await openTable(page, paragraph("Reference heading") + exact + next);
  const paint = await readTextPaint(page);
  const large = paint.find(({ text }) => text === "Large letters");
  const normal = paint.find(({ text }) => text === "Readable next line");
  expect(large).toBeDefined();
  expect(normal).toBeDefined();
  expect((normal?.y ?? 0) - (large?.y ?? 0)).toBeGreaterThan(8);
  await captureTable(page, info, 2875);
});
