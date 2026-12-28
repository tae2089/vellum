import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";
import { msgWithAttachedMessage } from "./msg-embedded-fixture";

test("#3755 a message attached to an MSG downloads and opens as its own mail", async ({
  page: p,
}, info) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "forward.msg",
    mimeType: "application/vnd.ms-outlook",
    buffer: msgWithAttachedMessage(),
  });
  await expect(button(p, "Page 1")).toBeVisible();
  await button(p, "Tools").click();
  await p.locator('[data-tool-tab="attachments"]').click();
  const panel = p.locator("vellum-attachment-panel");
  await panel.getByRole("button", { name: /Download/ }).click();
  const download = p.waitForEvent("download");
  await panel.locator('[data-action="confirm"]').click();
  const saved = await download;
  expect(saved.suggestedFilename()).toMatch(/\.msg$/);
  const bytes = await readFile((await saved.path()) as string);
  await p
    .locator("#file-picker")
    .setInputFiles({ name: "inner.msg", mimeType: "application/vnd.ms-outlook", buffer: bytes });
  await expect(p.locator(".text-layer").first()).toContainText("지난 회의에서 정한 일입니다.");
  await captureSheet(p, info, 3755);
});
