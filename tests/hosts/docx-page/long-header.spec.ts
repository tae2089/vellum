import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { expectHeader, openWithHeader } from "./header-fixture";

test("#2512 DOCX long header pushes the body below it", async ({ page: p }, info) => {
  const header = Array.from({ length: 7 }, (_, i) => `</w:p><w:p><w:r><w:t>line ${i}</w:t></w:r>`);
  const body =
    '<w:p><w:r><w:t>Body text</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rh"/></w:sectPr>';
  await openWithHeader(p, body, `<w:r><w:t>top</w:t></w:r>${header.join("")}`);
  await expectHeader(p, 0, "HDR:top");
  // Eight 12pt header lines start at 21.6pt of a default page, so they end at 117.6pt.
  const page = p.locator('.page-slot[data-page="0"]');
  const word = page.locator(".text-layer span", { hasText: "Body text" });
  const [outer, inner] = await Promise.all([page.boundingBox(), word.boundingBox()]);
  if (!outer || !inner) throw new Error("page or body text is not visible");
  expect((inner.y - outer.y) / outer.height).toBeGreaterThan(116 / 842);
  await captureTable(p, info, 2512);
});
