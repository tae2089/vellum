import { expect, test } from "@playwright/test";
import { openFloats } from "./float-fixture";

test("#3467 DOCX frame longer than a page goes on to the next", async ({ page: p }) => {
  const frame =
    '<w:framePr w:w="4000" w:vAnchor="page" w:hAnchor="page" w:x="1000" w:y="4000" w:wrap="around"/>';
  const body = Array.from(
    { length: 70 },
    (_, i) => `<w:p><w:pPr>${frame}</w:pPr><w:r><w:t>item${i}</w:t></w:r></w:p>`,
  ).join("");
  await openFloats(p, body);
  await p.getByRole("button", { name: "Page 2", exact: true }).click();
  await expect(p.locator('.page-slot[data-page="1"] .text-layer')).toContainText("item69");
});

test("#3549 DOCX frame paragraph longer than a page goes on to the next", async ({ page: p }) => {
  const frame =
    '<w:framePr w:w="4000" w:vAnchor="page" w:hAnchor="page" w:x="1000" w:y="2000" w:wrap="around"/>';
  const words = `${"item ".repeat(700)}finalword`;
  await openFloats(p, `<w:p><w:pPr>${frame}</w:pPr><w:r><w:t>${words}</w:t></w:r></w:p>`);
  await p.getByRole("button", { name: "Page 2", exact: true }).click();
  await expect(p.locator('.page-slot[data-page="1"] .text-layer')).toContainText("finalword");
});
