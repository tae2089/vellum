import { expect, test } from "@playwright/test";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

const part = (name: string, body: string) => [
  "--b",
  `Content-Type: text/plain; name="${name}"`,
  `Content-Disposition: attachment; filename="${name}"`,
  "",
  body,
];

const EML = [
  "Subject: Review",
  "MIME-Version: 1.0",
  'Content-Type: multipart/mixed; boundary="b"',
  "",
  "--b",
  "Content-Type: text/plain",
  "",
  "See the files.",
  ...part("review.txt", "preview"),
  ...part("notice.eml", "Subject: x"),
  "--b--",
  "",
].join("\r\n");

test("#2502 the Attachments panel lists the files of a mail", async ({ page: p }, info) => {
  await p.goto("/");
  await p
    .locator("#file-picker")
    .setInputFiles({ name: "review.eml", mimeType: "message/rfc822", buffer: Buffer.from(EML) });
  await expect(button(p, "Page 1")).toBeVisible();
  await button(p, "Tools").click();
  await p.locator('[data-tool-tab="attachments"]').click();
  const panel = p.locator("vellum-attachment-panel");
  await expect(panel.locator(".count")).toHaveText("2");
  await expect(panel.getByRole("listitem")).toHaveCount(2);
  await expect(panel.getByRole("listitem").first()).toContainText("review");
  await expect(panel.getByRole("listitem").first()).toContainText("7 B");
  await expect(panel.getByRole("button", { name: /Download/ })).toHaveCount(2);
  await captureSheet(p, info, 2502);
});

test("#3482 a file of a mail downloads with its own bytes after confirming", async ({
  page: p,
}) => {
  await p.goto("/");
  await p
    .locator("#file-picker")
    .setInputFiles({ name: "review.eml", mimeType: "message/rfc822", buffer: Buffer.from(EML) });
  await expect(button(p, "Page 1")).toBeVisible();
  await button(p, "Tools").click();
  await p.locator('[data-tool-tab="attachments"]').click();
  const panel = p.locator("vellum-attachment-panel");
  await panel.getByRole("button", { name: "Download review.txt" }).click();
  const download = p.waitForEvent("download");
  await panel.locator('[data-action="confirm"]').click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe("review.txt");
  const { readFile } = await import("node:fs/promises");
  expect(await readFile((await saved.path()) as string, "utf8")).toBe("preview");
});
