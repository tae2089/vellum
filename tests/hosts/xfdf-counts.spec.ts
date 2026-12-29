import { expect, test } from "@playwright/test";
import { pressMore } from "../more-menu";
import { comments, openFile, sample } from "./edit-fixture";

for (const mixed of [false, true]) {
  test(`XFDF counts detached replies consistently (mixed: ${mixed}) #2379`, async ({
    page: p,
  }, info) => {
    await openFile(p, sample);
    const extra = mixed
      ? `
<text name="first" page="0" rect="80,480,104,504"><contents>Root 111</contents></text>
<text name="second" page="0" rect="145,480,169,504" inreplyto="first"><contents>Child 222</contents></text>
<text name="third" page="0" rect="230,480,254,504" inreplyto="second"><contents>Nested 333</contents></text>`
      : "";
    const picker = p.locator("#xfdf-picker");
    await picker.setInputFiles({
      name: "detached.xfdf",
      mimeType: "application/vnd.adobe.xfdf",
      buffer: Buffer.from(`<xfdf xmlns="http://ns.adobe.com/xfdf/"><annots>${extra}
<text name="solo" page="1" rect="100,560,124,584" inreplyto="absent"><contents>Orphan 444</contents></text>
</annots></xfdf>`),
    });
    await comments(p);
    const card = p.locator("[data-review-id=solo]");
    await expect(card).toContainText("Orphan 444");
    await p.locator("[data-filter=status]").selectOption("none");
    await expect(card).toBeVisible();
    await pressMore(p, "export-xfdf");
    const dialog = p.locator("dialog[open]");
    const expected = mixed ? "1 annotations (3 replies)" : "0 annotations (1 replies)";
    await expect(dialog).toContainText(
      `Currently visible: ${expected}. Actual export (all annotations): ${expected}.`,
    );
    if (process.env.VELLUM_EVIDENCE && info.project.name === "wc" && mixed) {
      await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2379.png` });
    }
    const download = p.waitForEvent("download");
    await dialog.locator("[data-action=confirm]").click();
    const file = info.outputPath("export.xfdf");
    await (await download).saveAs(file);
    await openFile(p, sample);
    await picker.setInputFiles(file);
    await comments(p);
    await expect(card).toContainText("without a reachable original");
    await expect(p.locator(".review-item")).toHaveCount(mixed ? 2 : 1);
    if (mixed)
      await expect(p.locator(".review-reply-body")).toHaveText(["Child 222", "Nested 333"]);
  });
}
