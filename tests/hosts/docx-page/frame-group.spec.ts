import { expect, test } from "@playwright/test";
import { captureTable, openTable, paragraph } from "../docx-table-fixture";
import { spans } from "./float-fixture";

test("#2928 DOCX paragraphs with the same frame stack in it", async ({ page: p }, info) => {
  const frame =
    '<w:framePr w:w="3000" w:h="1200" w:hRule="exact" w:wrap="around" w:vAnchor="text" w:hAnchor="text" w:x="5000" w:y="100"/>';
  const framed = (text: string) =>
    `<w:p><w:pPr>${frame}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  await openTable(p, `${framed("upper")}${framed("lower")}${paragraph("body")}`);
  const [upper, lower] = await spans(p);
  expect(lower?.x).toBeCloseTo(upper?.x ?? 0, 0);
  expect((lower?.y ?? 0) - (upper?.y ?? 0)).toBeGreaterThan(10);
  await captureTable(p, info, 2928);
});
