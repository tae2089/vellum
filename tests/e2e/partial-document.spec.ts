import { expect, test } from "@playwright/test";
import { documentWarnings } from "../../packages/core/src/document-warnings";
import { getMessages } from "../../packages/core/src/i18n";
import { buildPartialDicom } from "../../packages/core/tests/dicom-partial-fixture";
import {
  failedDocuments,
  installFormatAdapters,
  partialDocuments,
} from "./partial-document-fixture";
import { replaceDocument } from "./replace-document";

const samples = partialDocuments(buildPartialDicom("metadata", 320));
const failures = failedDocuments(buildPartialDicom("pixels"));
test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await installFormatAdapters(page.locator("vellum-viewer"));
});

for (const name of Object.keys(samples) as Array<keyof typeof samples>) {
  test(`a partial document keeps readable content with a localized ${name} warning (#1300)`, async ({
    page,
  }) => {
    const viewer = page.locator("vellum-viewer");
    await replaceDocument(viewer, samples[name]);
    const banner = viewer.getByTestId("document-warnings-banner");
    await expect(banner).toHaveRole("status");
    await banner.getByTestId("document-warnings-toggle").click();
    const item = banner.getByRole("listitem");
    const warning = documentWarnings[name];
    await expect(item).toHaveText([getMessages("ko").ui.documentWarningMessages?.[warning] ?? ""]);
    await expect(viewer.locator(".page-slot canvas").first()).toBeVisible();
    await viewer.evaluate((el) => el.setAttribute("locale", "en"));
    await expect(item).toHaveText([warning]);
    await replaceDocument(viewer, {
      name: "complete.dcm",
      mimeType: "application/dicom",
      buffer: Buffer.from(buildPartialDicom("complete")),
    });
    await expect(banner).toHaveCount(0);
  });
}

for (const name of ["external", "pixels"] as const) {
  test(`missing ${name} data reports an error instead of an empty page (#1300)`, async ({
    page,
  }) => {
    const viewer = page.locator("vellum-viewer");
    await viewer.locator("#file-picker").setInputFiles(failures[name]);
    const message = (lang: "ko" | "en") =>
      name === "external"
        ? getMessages(lang).errors.GLTF_RESOURCE_MISSING
        : (getMessages(lang).ui.incompleteDicomPixels ?? "Missing DICOM translation");
    const notice = viewer.locator(".error-banner");
    await expect(notice).toContainText(message("ko"));
    await expect(viewer.locator(".page-slot canvas")).toHaveCount(0);
    await viewer.evaluate((el) => el.setAttribute("locale", "en"));
    await expect(notice).toContainText(message("en"));
    await expect(notice).not.toContainText("parts/triangle.bin");
  });
}
