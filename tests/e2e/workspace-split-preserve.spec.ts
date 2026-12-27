import { expect, type Page, test } from "@playwright/test";
import { mountWorkspace } from "./mount-workspace";
import { replaceDocument } from "./replace-document";

function mail(subject: string) {
  const lines = [
    "From: sender@example.com",
    "To: reader@example.com",
    `Subject: ${subject}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    `${subject} body`,
    "",
  ];
  return {
    name: `${subject.toLowerCase()}.eml`,
    mimeType: "message/rfc822",
    buffer: Buffer.from(lines.join("\r\n")),
  };
}

async function openWorkspace(page: Page) {
  const ws = await mountWorkspace(page);
  return {
    ws,
    primary: ws.locator('vellum-viewer[data-pane="primary"]'),
    secondary: ws.locator('vellum-viewer[data-pane="secondary"]'),
    tabs: ws.locator('.tab-bar [role="tab"]'),
    split: ws.locator('button[data-action="toggle-split"]'),
    selection: ws.getByRole("combobox", { name: "Secondary pane tab" }),
  };
}

test("a file opened over the shared tab in the secondary pane gets its own tab (#2582)", async ({
  page,
}) => {
  const { primary, secondary, tabs, split, selection } = await openWorkspace(page);
  await replaceDocument(primary, mail("Meeting"));
  await split.click();
  await expect(secondary).toContainText("Meeting body");
  await replaceDocument(secondary, mail("Project"));
  await expect(secondary).toContainText("Project body");
  await expect(tabs).toHaveCount(2);
  await expect(selection.locator("option:checked")).toHaveText("Document 2");
  await expect(primary).toContainText("Meeting body");

  await split.click();
  await expect(secondary).toHaveCount(0);
  await expect(primary).toContainText("Meeting body");
  await split.click();
  await expect(secondary).toContainText("Project body");
  await tabs.nth(1).click();
  await expect(primary).toContainText("Project body");
});
