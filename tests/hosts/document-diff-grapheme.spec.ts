import path from "node:path";
import { expect, test } from "@playwright/test";
import type { VellumDiffViewerElement } from "../../packages/ui/src/components/vellum-diff-viewer.js";

const fsUrl = (relative: string) => `/@fs/${path.resolve(relative).replaceAll(path.sep, "/")}`;

test("grapheme comparison highlights only the changed Korean character #4181", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(
    async ({ api, component }) => {
      const { diffPageTexts }: typeof import("../../packages/core/src/index.js") = await import(
        api
      );
      await import(component);
      const viewer = document.createElement("vellum-diff-viewer") as VellumDiffViewerElement;
      viewer.dataset.testid = "grapheme-diff-viewer";
      viewer.textDiff = diffPageTexts("서울특별시청", "서울특별시장", 0, {
        granularity: "grapheme",
      });
      viewer.style.cssText = "position:fixed;top:80px;left:12%;width:76%;z-index:10;height:200px";
      document.body.append(viewer);
    },
    {
      api: fsUrl("packages/core/dist/index.js"),
      component: fsUrl("packages/ui/dist/components/vellum-diff-viewer.js"),
    },
  );

  const viewer = page.getByTestId("grapheme-diff-viewer");
  const comparison = viewer.locator('[data-diff-unit="grapheme"]');
  await expect(comparison.locator('[data-side="before"] .word-flow')).toHaveText("서울특별시청");
  await expect(comparison.locator('[data-side="after"] .word-flow')).toHaveText("서울특별시장");
  await expect(comparison.locator(".op-delete")).toHaveText("청");
  await expect(comparison.locator(".op-insert")).toHaveText("장");
  await expect(viewer.locator(".badge-add")).toHaveText("+1");
  await expect(viewer.locator(".badge-del")).toHaveText("-1");

  await viewer.locator('[data-diff-mode="overlay"]').click();
  await expect(comparison.locator(".word-flow")).toHaveText("서울특별시청장");
  await expect(comparison.locator(".op-delete")).toHaveText("청");
  await expect(comparison.locator(".op-insert")).toHaveText("장");
});
