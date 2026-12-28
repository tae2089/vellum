import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { button } from "../edit-fixture";
import { openFloats } from "./float-fixture";

test("#2611 DOCX footnotes restart on each page", async ({ page: p }, info) => {
  const note = (id: number) =>
    `<w:footnote w:id="${id}"><w:p><w:r><w:t>note${id}</w:t></w:r></w:p></w:footnote>`;
  const text = (id: number, props = "") =>
    `<w:p><w:pPr>${props}</w:pPr><w:r><w:t>body${id}</w:t><w:footnoteReference w:id="${id}"/></w:r></w:p>`;
  await openFloats(
    p,
    `${text(1)}${text(2, "<w:pageBreakBefore/>")}<w:sectPr><w:footnotePr><w:numRestart w:val="eachPage"/></w:footnotePr></w:sectPr>`,
    { "word/footnotes.xml": `<w:footnotes>${note(1)}${note(2)}</w:footnotes>` },
  );
  await button(p, "Page 2").click();
  const second = p.locator('.page-slot[data-page="1"] .text-layer');
  await expect(second).toContainText("body2[1]");
  await expect(second).toContainText("[1] note2");
  await captureTable(p, info, 2611);
});
