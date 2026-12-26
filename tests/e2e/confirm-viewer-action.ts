import { expect, type Locator } from "@playwright/test";

export async function confirmViewerAction(viewer: Locator) {
  const dialog = viewer.locator('dialog[data-action="confirm-dialog"]');
  await dialog.locator('button[data-action="confirm"]').click();
  await expect(dialog).toBeHidden();
}
