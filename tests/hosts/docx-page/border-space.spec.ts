import { expect, test } from "@playwright/test";
import { captureTable, openTable, paragraph } from "../docx-table-fixture";
import { spans } from "./float-fixture";

test("#2855 DOCX border spacing keeps the next paragraphs clear", async ({ page: p }, info) => {
  const edge = 'w:val="single" w:sz="8" w:space="20" w:color="000000"';
  const boxed = `<w:p><w:pPr><w:pBdr><w:top ${edge}/><w:bottom ${edge}/></w:pBdr></w:pPr><w:r><w:t>boxed</w:t></w:r></w:p>`;
  await openTable(p, `${paragraph("above")}${boxed}${paragraph("below")}`);
  const [above, inside, below] = await spans(p);
  expect((inside?.y ?? 0) - (above?.y ?? 0)).toBeGreaterThan(35);
  expect((below?.y ?? 0) - (inside?.y ?? 0)).toBeGreaterThan(35);
  await captureTable(p, info, 2855);
});
