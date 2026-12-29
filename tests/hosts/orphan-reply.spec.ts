import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { pressMore } from "../more-menu";
import { button, comments, evidence, openFile, sample, save } from "./edit-fixture";

test("orphan reply retains its reference across PDF and XFDF saves #2378", async ({
  page: p,
}, info) => {
  await openFile(p, sample);
  const picker = p.locator("#xfdf-picker");
  const card = p.locator("[data-review-id=solo]");
  async function verify() {
    await comments(p);
    await expect(card).toContainText("Orphan 444");
    await expect(card).toContainText("without a reachable original");
    await expect(p.locator(".annot-item")).toHaveCount(0);
  }
  await picker.setInputFiles({
    name: "orphan.xfdf",
    mimeType: "application/vnd.adobe.xfdf",
    buffer: Buffer.from(`<xfdf xmlns="http://ns.adobe.com/xfdf/"><annots>
<text name="solo" page="1" rect="100,560,124,584" inreplyto="absent"><contents>Orphan 444</contents></text>
</annots></xfdf>`),
  });
  await verify();
  const pdf = await save(p, info, "orphan.pdf");
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles(pdf);
  await expect(button(p, "Page 1")).toBeVisible();
  await verify();
  await evidence(p, 2378);
  const download = p.waitForEvent("download");
  await pressMore(p, "export-xfdf");
  const path = info.outputPath("saved.xfdf");
  await (await download).saveAs(path);

  expect(await readFile(path, "utf8")).toContain('inreplyto="absent"');
  await openFile(p, sample);
  await picker.setInputFiles(path);
  await verify();
});
