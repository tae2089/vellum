import { expect, type Locator, test } from "@playwright/test";
import { button, evidence, openFile, sample } from "./edit-fixture";

async function checkRows(viewer: Locator) {
  const clipped = await viewer
    .locator(".toolbar, .toolbar-group, .annotation-toolbar")
    .evaluateAll((rows) =>
      rows
        .filter((r) => r.scrollWidth > r.clientWidth + 1)
        .map((r) => [r.className, r.clientWidth, r.scrollWidth]),
    );
  expect(clipped).toEqual([]);
  for (const label of [
    "Hide Panel",
    "Next",
    "Zoom in",
    "Search",
    "Tools",
    "Watermark",
    "Import XFDF",
  ]) {
    await expect(viewer.getByRole("button", { name: label, exact: true })).toBeInViewport({
      ratio: 0.98,
    });
  }
}
test("desktop and split toolbars expose controls without horizontal clipping #2387", async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 1142, height: 900 });
  await openFile(p, sample, true);
  const primary = p.locator('[data-pane="primary"]');
  await button(p, "Dark").focus();
  await checkRows(primary);
  await p.setViewportSize({ width: 1280, height: 900 });
  await button(p, "Split View").click();
  await expect(button(p, "Page 1")).toHaveCount(2);
  for (const pane of [primary, p.locator('[data-pane="secondary"]')]) {
    await checkRows(pane);
    await pane.getByRole("button", { name: "Next", exact: true }).click();
    await expect(pane.locator(".page-input")).toHaveValue("2");
    await pane.getByRole("button", { name: "Search", exact: true }).click();
    await expect(pane.getByRole("search")).toBeVisible();
  }
  await evidence(p, 2387);
});
