import { expect, test } from "@playwright/test";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { confirmViewerAction } from "../e2e/confirm-viewer-action";
import { verifyRemoval } from "./verify-removal";

test("Workspace journey restores the edited second tab and scopes diagnostics", async ({
  page,
}) => {
  await page.goto("/workspace.html");
  const ws = page.locator("vellum-workspace");
  const primary = ws.locator('[data-pane="primary"]');
  const secondary = ws.locator('[data-pane="secondary"]');
  const tabs = ws.locator('.tab-bar [role="tab"]');
  const split = ws.locator('[data-action="toggle-split"]');
  const text = '.page-slot[data-page="0"] .text-layer';
  await primary.locator("#file-picker").setInputFiles("tests/fixtures/korean-sample.pdf");
  await expect(primary.locator(text)).toContainText("한글 PDF");
  await ws.locator('[data-action="add-tab"]').click();
  await expect(primary.locator(".empty-state")).toBeVisible();
  await primary
    .locator("#file-picker")
    .setInputFiles({ name: "second.pdf", mimeType: "application/pdf", buffer: buildTextPdf(3) });
  await expect(primary.locator(text)).toContainText("token-1");
  await tabs.first().click();
  await expect(primary.locator(text)).toContainText("한글 PDF");
  await split.click();
  await expect(secondary.locator(text)).toContainText("token-1");
  const log = await ws.evaluateHandle((host) => {
    const entries: string[] = [];
    for (const pane of ["primary", "secondary"]) {
      const el = host.shadowRoot?.querySelector(`[data-pane="${pane}"]`);
      for (const type of ["viewer-diagnostic", "viewer-error", "document-load"])
        el?.addEventListener(type, () => entries.push(`${pane}/${type}`));
    }
    return entries;
  });
  await secondary.locator("#file-picker").setInputFiles({
    name: "invalid.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-broken"),
  });
  await expect
    .poll(() => log.jsonValue())
    .toEqual(["secondary/viewer-diagnostic", "secondary/viewer-error"]);
  await expect(primary.locator(text)).toContainText("한글 PDF");
  await secondary.locator('[data-thumb-page="0"] [data-page-action="delete"]').click();
  await confirmViewerAction(secondary);
  await expect(secondary.locator(text)).toContainText("token-2");
  await split.click();
  await expect(secondary).toHaveCount(0);
  await expect(tabs).toHaveCount(2);
  await tabs.nth(1).click();
  await expect(primary.locator(text)).toContainText("token-2");
  await expect(primary.locator(".page-input + span")).toHaveText("/ 2");
  await tabs.first().click();
  await expect(primary.locator(text)).toContainText("한글 PDF");
  await split.click();
  await expect(secondary.locator(text)).toContainText("token-2");
  await split.click();
  await expect(secondary).toHaveCount(0);
  await expect(tabs).toHaveCount(2);
  expect((await log.jsonValue()).filter((value) => value === "primary/document-load")).toHaveLength(
    2,
  );
  await log.dispose();
  await verifyRemoval(page, "workspace");
});
