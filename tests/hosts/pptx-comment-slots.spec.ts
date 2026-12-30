import { expect, test } from "@playwright/test";
import {
  commentsXml,
  positionlessCommentDeck,
} from "../../packages/core/tests/pptx-positionless-comments-fixture.js";
import { comments } from "./edit-fixture";

test("#4106 can select every unpositioned PPTX comment", async ({ page }, info) => {
  const count = 18;
  await page.goto("/");
  await page.locator("#file-picker").setInputFiles({
    name: "slide-review.pptx",
    mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    buffer: Buffer.from(positionlessCommentDeck(commentsXml(count))),
  });
  const notes = page.locator(".page-slot .annot-note");
  await expect(notes).toHaveCount(count);
  const distinct = await notes.evaluateAll(
    (items) =>
      new Set(
        items.map((item) => {
          const { x, y } = item.getBoundingClientRect();
          return `${x}/${y}`;
        }),
      ).size,
  );
  expect(distinct).toBe(count);

  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc") {
    await page.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/after.png` });
  }
  for (const note of await notes.all()) {
    await note.click();
    await expect(note).toHaveClass(/selected/);
  }
  await comments(page);
  await expect(page.locator(".review-preview")).toHaveText(
    Array.from({ length: count }, (_, i) => `Review note ${i + 1}`),
  );
});
