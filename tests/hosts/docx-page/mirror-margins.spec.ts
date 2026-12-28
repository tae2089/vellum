import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { button } from "../edit-fixture";
import { openFloats } from "./float-fixture";

test("#2630 DOCX mirrored margins swap on even pages", async ({ page: p }, info) => {
  const text = (value: string, props = "") =>
    `<w:p><w:pPr>${props}</w:pPr><w:r><w:t>${value}</w:t></w:r></w:p>`;
  await openFloats(
    p,
    `${text("odd")}${text("even", "<w:pageBreakBefore/>")}<w:sectPr><w:pgMar w:left="3000" w:right="800" w:top="1440" w:bottom="1440"/></w:sectPr>`,
    { "word/settings.xml": "<w:settings><w:mirrorMargins/></w:settings>" },
  );
  const left = async (page: number, value: string) => {
    const slot = p.locator(`.page-slot[data-page="${page}"]`);
    const outer = await slot.boundingBox();
    const inner = await slot.locator(".text-layer span", { hasText: value }).boundingBox();
    return outer && inner ? (inner.x - outer.x) / outer.width : 0;
  };
  await expect.poll(() => left(0, "odd")).toBeCloseTo(150 / 595, 2);
  await button(p, "Page 2").click();
  await expect.poll(() => left(1, "even")).toBeCloseTo(40 / 595, 2);
  await captureTable(p, info, 2630);
});
