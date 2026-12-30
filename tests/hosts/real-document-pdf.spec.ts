import { expect, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { replaceDocument } from "../e2e/replace-document.js";
import { readVerifiedFixture, verifyFixtureDigest } from "./real-documents/fixture-bytes.js";
import { pdfRegressionCases } from "./real-documents/pdf-cases.js";

for (const fixture of pdfRegressionCases) {
  test(`real-document/${fixture.id}`, {
    annotation: { type: "real-document", description: fixture.id },
  }, async ({ page }) => {
    const buffer = await readVerifiedFixture(fixture);
    await page.goto("/");
    const viewer = page.locator("vellum-viewer");
    await replaceDocument(viewer, { name: fixture.file, mimeType: "application/pdf", buffer });
    await expect(viewer.locator(".page-slot canvas").first(), "rendered page").toBeVisible();
    const actual = await viewer.evaluate(async (element: VellumViewerElement, query) => {
      const engine = element.getEngine();
      const pageCount = engine.getState().document?.pageCount;
      const { matches } = await engine.search(query);
      const pages = [...new Set(matches.map(({ pageIndex }) => pageIndex + 1))].sort(
        (a, b) => a - b,
      );
      return { pageCount, pages };
    }, fixture.search.text);
    expect(actual.pageCount, "page count").toBe(fixture.pageCount);
    expect(actual.pages, "search hit pages").toEqual(fixture.search.pages);
  });
}

test("PDF fixture fingerprint rejects replaced bytes", async () => {
  const fixture = pdfRegressionCases[0];
  const bytes = await readVerifiedFixture(fixture);
  const changed = Buffer.concat([bytes, Buffer.of(0)]);
  expect(() => verifyFixtureDigest(fixture, changed)).toThrow(
    `${fixture.id}: fixture checksum mismatch`,
  );
});
