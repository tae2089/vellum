import path from "node:path";
import { expect, test } from "@playwright/test";
import { getMessages } from "../../packages/core/src/i18n.js";
import type { VellumWorkspaceElement } from "../../packages/ui/src/components/vellum-workspace.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { confirmViewerAction } from "./confirm-viewer-action";
import { mountWorkspace } from "./mount-workspace";
import { replaceDocument } from "./replace-document";

test("a failed secondary save keeps the split open for retry with a localized, masked warning (#1383)", async ({
  page,
}) => {
  const ws = await mountWorkspace(page, { splitMode: true });
  const toggle = ws.locator('[data-action="toggle-split"]');
  const left = ws.locator('[data-pane="primary"]');
  const right = ws.locator('[data-pane="secondary"]');
  await replaceDocument(left, path.resolve("tests/fixtures/korean-sample.pdf"));
  await expect(right.locator(".page-input + span")).toHaveText("/ 2");
  await right.locator('[data-thumb-page="0"] [data-page-action="delete"]').click();
  await confirmViewerAction(right);
  const remaining = '.page-slot[data-page="0"] .text-layer';
  await expect(right.locator(remaining)).toContainText("2페이지");
  await right.evaluate((el) => {
    const host = el as VellumViewerElement;
    const save = host.saveDocument;
    host.saveDocument = async () => {
      host.saveDocument = save;
      throw new Error("Synthetic failure");
    };
  });
  await ws.evaluate((el) => {
    const host = el as VellumWorkspaceElement;
    host.locale = "ko";
    host.maskTitles = true;
  });
  await toggle.click();
  const alert = ws.getByRole("alert").filter({ hasText: getMessages("ko").ui.workspaceSaveFailed });
  await expect(alert).toBeVisible();
  await expect(alert.locator("strong")).toHaveText("문서 1");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(ws).toHaveAttribute("split-mode");
  await expect(right.locator(remaining)).toContainText("2페이지");
  await expect(left.locator(".page-input + span")).toHaveText("/ 2");
  await ws.evaluate((el) => {
    (el as VellumWorkspaceElement).locale = "en";
  });
  const english = ws
    .getByRole("alert")
    .filter({ hasText: getMessages("en").ui.workspaceSaveFailed });
  await english.getByRole("button", { name: "Close" }).click();
  await toggle.click();
  await expect(right).toHaveCount(0);
  await expect(left.locator(".page-input + span")).toHaveText("/ 1");
  await expect(left.locator(remaining)).toContainText("2페이지");
});
