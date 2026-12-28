import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { openWithHeader } from "./header-fixture";
import { headerInk } from "./header-ink";

test("#2510 DOCX header tabs keep left, center and right groups apart", async ({
  page: p,
}, info) => {
  const body =
    '<w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rh"/></w:sectPr>';
  // A default page has 487pt between its margins: 4870 and 9740 twips.
  const tabs =
    '<w:pPr><w:tabs><w:tab w:val="center" w:pos="4870"/><w:tab w:val="right" w:pos="9740"/></w:tabs></w:pPr>';
  const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
  const header = `</w:p><w:p>${tabs}${run("LEFT")}<w:r><w:tab/></w:r>${run("CENTER")}<w:r><w:tab/></w:r>${run("RIGHT")}`;
  await openWithHeader(p, body, header);
  // The fixture's first paragraph ("HDR:") is one line; the tabbed line follows it.
  await expect.poll(async () => Math.max(0, ...(await headerInk(p)))).toBeGreaterThan(0.85);
  const ink = await headerInk(p);
  const inside = (from: number, to: number) => ink.some((x) => x > from && x < to);
  expect(inside(0.45, 0.55)).toBe(true);
  expect(inside(0.25, 0.4)).toBe(false);
  expect(inside(0.62, 0.8)).toBe(false);
  await captureTable(p, info, 2510);
});
