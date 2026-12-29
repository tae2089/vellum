import { expect, test } from "@playwright/test";
import { annotate } from "../../more-menu";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";
import { annotationPdf } from "./pdf-annot-fixture";

const NOTE = "<< /Type /Annot /Subtype /Square /Rect [10 10 20 20] /C [1 0 0] /NM (ref) /F 4 >>";

test("#2568 a stamp turns as one piece with its page", async ({ page: p }, info) => {
  await p.goto("/");
  await p
    .locator("#file-picker")
    .setInputFiles({ name: "a.pdf", mimeType: "application/pdf", buffer: annotationPdf([NOTE]) });
  await expect(button(p, "Page 1")).toBeVisible();
  await annotate(p);
  await button(p, "Stamp").click();
  await p
    .locator(".annotation-layer")
    .first()
    .click({ position: { x: 200, y: 200 } });
  const stamp = p.locator(".annot-stamp").first();
  await expect(stamp).toBeVisible();
  const upright = await stamp.boundingBox();
  for (const turns of [1, 2, 3]) {
    await button(p, "Rotate").click();
    await expect
      .poll(async () => {
        const box = await stamp.boundingBox();
        return box ? box.width > box.height : undefined;
      })
      .toBe(turns === 2);
    const box = await stamp.boundingBox();
    // The same box, only turned.
    const long = Math.max(box?.width ?? 0, box?.height ?? 0);
    expect(Math.abs(long - (upright?.width ?? 0))).toBeLessThan(4);
    if (turns === 1) await captureSheet(p, info, 2568);
  }
});
