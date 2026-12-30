import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { button, openFile, sample } from "./edit-fixture";

test("names the split workspace tab from a parameterized Office MIME type #4255", async ({
  page,
}) => {
  await openFile(page, sample, true);
  await button(page, "Split View").click();
  const secondary = page.locator('vellum-viewer[data-pane="secondary"]');
  await expect(secondary.locator(".page-slot canvas").first()).toBeVisible();
  await secondary.locator("#file-picker").setInputFiles({
    name: "review.docx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document; charset=utf-8",
    buffer: await readFile("tests/fixtures/rich-korean-sample.docx"),
  });
  const tabs = page.getByRole("tablist", { name: "Workspace Tabs" }).getByRole("tab");
  await expect(tabs).toHaveCount(2);
  await expect(tabs.locator(":scope > span")).toHaveText(["Document 1", "review.docx"]);
});
