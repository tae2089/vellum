import { expect, test } from "@playwright/test";
import { captureTable, openTable, paragraph } from "../docx-table-fixture";
import { spans } from "./float-fixture";

test("#2927 DOCX bottom frame of several paragraphs stays on the page", async ({
  page: p,
}, info) => {
  const frame =
    '<w:framePr w:w="3000" w:wrap="around" w:vAnchor="page" w:hAnchor="page" w:x="1000" w:yAlign="bottom"/>';
  const framed = Array.from(
    { length: 6 },
    (_, i) => `<w:p><w:pPr>${frame}</w:pPr><w:r><w:t>bottom${i}</w:t></w:r></w:p>`,
  ).join("");
  await openTable(p, `${framed}${paragraph("body")}`);
  const found = (await spans(p)).filter((s) => s.text.startsWith("bottom"));
  expect(found).toHaveLength(6);
  for (const line of found) expect(line.y + line.height).toBeLessThanOrEqual(843);
  expect(found.at(-1)?.y).toBeGreaterThan(810);
  await captureTable(p, info, 2927);
});
