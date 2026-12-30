import path from "node:path";
import { expect, test } from "@playwright/test";
import type { VellumDiffViewerElement } from "../../packages/ui/src/components/vellum-diff-viewer.js";

const fsUrl = (relative: string) => `/@fs/${path.resolve(relative).replaceAll(path.sep, "/")}`;

test("document comparison treats a lone CR as a line break (#4180)", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(
    async ({ api, component }) => {
      const { diffPageTexts }: typeof import("../../packages/core/src/index.js") = await import(
        api
      );
      await import(component);
      const viewer = document.createElement("vellum-diff-viewer") as VellumDiffViewerElement;
      viewer.dataset.testid = "cr-diff-viewer";
      viewer.textDiff = diffPageTexts(
        "Budget approvals\rVendor records",
        "Budget approvals\nVendor records",
      );
      viewer.style.cssText = "position:fixed;inset:80px 12% auto;z-index:10;height:280px";
      document.body.append(viewer);
    },
    {
      api: fsUrl("packages/core/dist/index.js"),
      component: fsUrl("packages/ui/dist/components/vellum-diff-viewer.js"),
    },
  );

  const viewer = page.getByTestId("cr-diff-viewer");
  await expect(viewer.locator(".badge-add")).toHaveText("+0");
  await expect(viewer.locator(".badge-del")).toHaveText("-0");
  await expect(viewer).toContainText("Vendor records");
});
