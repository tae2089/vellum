import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { fixtureWorkbookBytes } from "../../packages/core/tests/xlsx-workbook-fixture";
import type { InteractivePrintHost } from "../../packages/ui/src/controllers/print-interactive.ts";
import type { PrintResult } from "../../packages/ui/src/controllers/print-types.ts";
import { markerPdf } from "../e2e/page-marker-fixture";
import { showPrintProof } from "./xlsx-page/print-proof";

test.skip(
  process.env.VELLUM_HOST_MODE === "preview",
  "The explicit-selection controller is imported through Vite's development module route.",
);

for (const withLayout of [false, true]) {
  const extension = withLayout ? "xlsx" : "pdf";
  test(`prints repeated ${extension} screen selections once and reports a partial result #4188`, async ({
    page,
  }, info) => {
    await showPrintProof(page);
    await page.goto("/");
    const bytes = withLayout
      ? fixtureWorkbookBytes([
          { name: "Short", rows: [["First"]] },
          { name: "Long", rows: Array.from({ length: 120 }, (_, index) => [`Row ${index + 1}`]) },
        ])
      : markerPdf([
          { marker: "FIRST", width: 100, height: 100, rotation: 0, color: [204, 51, 0] },
          { marker: "SECOND", width: 200, height: 200, rotation: 0, color: [0, 102, 153] },
        ]);
    await page.locator("#file-picker").setInputFiles({
      name: `repeat-selection.${extension}`,
      mimeType: "application/octet-stream",
      buffer: Buffer.from(bytes),
    });
    await page.getByRole("button", { name: "Page 2", exact: true }).click();

    const viewer = page.locator("vellum-viewer").first();
    const expected = await viewer.evaluate(
      async (element: HTMLElement, url) => {
        const { runInteractivePrint } = (await import(
          url
        )) as typeof import("../../packages/ui/src/controllers/print-interactive.ts");
        const host = element as HTMLElement & InteractivePrintHost;
        const doc = host.getEngine().getState().document;
        if (doc?.pageCount !== 2) throw new Error("Expected two screen pages");
        element.addEventListener(
          "vellum-print-result",
          (event) => {
            element.dataset.testPrintResult = JSON.stringify(
              (event as CustomEvent<PrintResult>).detail,
            );
          },
          { once: true },
        );
        void runInteractivePrint(host, { scale: 0.6, pageIndices: [1, 1] });
        return {
          requestedPages:
            doc.printPages?.filter((paper) => paper.sourcePageIndex === 1).length ?? 1,
          documentPageCount: doc.printPages?.length ?? doc.pageCount,
          usesLayout: Boolean(doc.printPages),
        };
      },
      `/@fs/${resolve("packages/ui/dist/controllers/print-interactive.js")}`,
    );
    expect(expected.usesLayout).toBe(withLayout);
    if (withLayout) expect(expected.requestedPages).toBeGreaterThan(1);

    const proof = page.locator(".print-proof canvas");
    await expect(proof.first()).toBeVisible();
    await page.locator('iframe[aria-hidden="true"]').evaluate((element: HTMLIFrameElement) => {
      element.contentWindow?.dispatchEvent(new Event("afterprint"));
    });
    await expect(viewer).toHaveAttribute("data-test-print-result", /"status":"printed"/);
    await page.screenshot({ path: info.outputPath(`print-proof-${extension}.png`) });
    const result = await viewer.evaluate((element: HTMLElement) =>
      JSON.parse(element.dataset.testPrintResult ?? "{}"),
    );
    await expect(proof).toHaveCount(expected.requestedPages);
    expect(result).toMatchObject({
      status: "printed",
      requestedPages: expected.requestedPages,
      printedPages: expected.requestedPages,
      documentPageCount: expected.documentPageCount,
      isPartial: true,
      partialReason: "page-range",
    });
    if (!withLayout) expect(result.pageRangeSummary).toBe("2");

    await page.locator(".print-proof").evaluate((element) => element.remove());
    await expect(page.getByTestId("print-status-message")).toContainText(
      `Printed ${expected.requestedPages} of ${expected.documentPageCount} pages`,
    );
    await page.screenshot({ path: info.outputPath(`partial-notice-${extension}.png`) });
  });
}
