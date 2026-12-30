import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { fixtureWorkbookBytes } from "../../packages/core/tests/xlsx-workbook-fixture";
import type { InteractivePrintHost } from "../../packages/ui/src/controllers/print-interactive.ts";
import { markerPdf } from "../e2e/page-marker-fixture";

test.skip(
  process.env.VELLUM_HOST_MODE === "preview",
  "The explicit-selection controller is imported through Vite's development module route.",
);

for (const withLayout of [false, true]) {
  const extension = withLayout ? "xlsx" : "pdf";
  test(`prevents the print budget dialog from adding unrequested ${extension} pages #4187`, async ({
    page,
  }, info) => {
    await page.goto("/");
    const bytes = withLayout
      ? fixtureWorkbookBytes([
          { name: "Small", rows: [["Small"]], tail: '<pageSetup paperSize="11"/>' },
          { name: "Large", rows: [["Large"]], tail: '<pageSetup paperSize="5"/>' },
        ])
      : markerPdf([
          { marker: "SMALL", width: 100, height: 100, rotation: 0, color: [0, 102, 153] },
          { marker: "LARGE", width: 200, height: 200, rotation: 0, color: [204, 51, 0] },
        ]);
    await page.locator("#file-picker").setInputFiles({
      name: `print-selection.${extension}`,
      mimeType: "application/octet-stream",
      buffer: Buffer.from(bytes),
    });
    await expect(page.getByRole("button", { name: "Page 2", exact: true })).toBeVisible();

    const viewer = page.locator("vellum-viewer").first();
    const selection = await viewer.evaluate(
      async (element: HTMLElement, url) => {
        const { runInteractivePrint } = (await import(
          url
        )) as typeof import("../../packages/ui/src/controllers/print-interactive.ts");
        const host = element as HTMLElement & InteractivePrintHost;
        const doc = host.getEngine().getState().document;
        const pages = doc?.printPages ?? doc?.pages;
        if (pages?.length !== 2) throw new Error("Expected two print pages");
        const scale = 0.2;
        const firstPage = pages[0];
        const maxTotalPixels =
          Math.ceil(firstPage.width * scale) * Math.ceil(firstPage.height * scale);
        void runInteractivePrint(host, {
          scale,
          pageIndices: [1],
          pixelBudget: { maxTotalPixels, minScale: 0.25 },
        });
        return { usesLayout: Boolean(doc?.printPages) };
      },
      `/@fs/${resolve("packages/ui/dist/controllers/print-interactive.js")}`,
    );
    expect(selection.usesLayout).toBe(withLayout);

    const dialog = page.getByTestId("print-budget-dialog");
    await expect(dialog.getByTestId("print-range-input")).toHaveValue("");
    await dialog.getByTestId("print-range-input").fill("1");
    await page.screenshot({ path: info.outputPath(`print-range-${extension}.png`) });
    await expect(dialog.getByTestId("print-range-error")).toContainText(
      "within the screen selection (2)",
    );
    await expect(dialog.getByRole("button", { name: "Start print" })).toBeDisabled();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
  });
}
