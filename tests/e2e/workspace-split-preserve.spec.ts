import { readFileSync } from "node:fs";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { annotate } from "../more-menu";
import { mountWorkspace } from "./mount-workspace";
import { replaceDocument } from "./replace-document";

const form = readFileSync("tests/fixtures/acroform-sample.pdf");
const applicant = 'input[data-field-name="applicant_name"]';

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
    notice: ws.locator(".workspace-notice"),
  };
}

async function openFormSplit(page: Page) {
  const app = await openWorkspace(page);
  await replaceDocument(app.primary, {
    name: "form.pdf",
    mimeType: "application/pdf",
    buffer: form,
  });
  await fill(app.primary, "INIT_VAL");
  await app.split.click();
  await expect(app.secondary.locator(applicant)).toHaveValue("INIT_VAL");
  return app;
}

async function fill(pane: Locator, value: string) {
  await pane.locator(applicant).fill(value);
  await pane.locator(applicant).press("Tab");
}

async function addNote(pane: Locator) {
  await annotate(pane);
  await pane.locator('button[data-tool="note"]').click();
  await pane.locator('.page-slot[data-page="0"]').click({ position: { x: 40, y: 40 } });
  await expect(pane.locator(".annot-item")).toHaveCount(1);
}

async function notes(pane: Locator) {
  return pane.evaluate(
    async (el) => (await (el as VellumViewerElement).getEngine().listAnnotations()).length,
  );
}

for (const first of ["primary", "secondary"] as const) {
  test(`edits in both panes of one document survive closing the split, ${first} first (#2641)`, async ({
    page,
  }) => {
    const { primary, secondary, tabs, split, notice } = await openFormSplit(page);
    if (first === "primary") await fill(primary, "PRIMARY_EDIT");
    await addNote(secondary);
    if (first === "secondary") await fill(primary, "PRIMARY_EDIT");

    await split.click();
    await expect(secondary).toHaveCount(0);
    await expect(tabs).toHaveCount(2);
    await expect(primary.locator(applicant)).toHaveValue("PRIMARY_EDIT");
    expect(await notes(primary)).toBe(0);
    await expect(notice).toContainText("Both panes");

    await tabs.nth(1).click();
    await expect(primary.locator(applicant)).toHaveValue("INIT_VAL");
    await expect.poll(() => notes(primary)).toBe(1);
  });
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
