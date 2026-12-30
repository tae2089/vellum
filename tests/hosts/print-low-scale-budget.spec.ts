import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { InteractivePrintHost } from "../../packages/ui/src/controllers/print-interactive.ts";
import type { PrintResult } from "../../packages/ui/src/controllers/print-types.ts";
import { markerPdf } from "../e2e/page-marker-fixture";
import { showPrintProof } from "./xlsx-page/print-proof";

test.skip(
  process.env.VELLUM_HOST_MODE === "preview",
  "The explicit-scale controller is imported through Vite's development module route.",
);

test("keeps a printable page at the requested scale below the print floor #4186", async ({
  page,
}, info) => {
  await showPrintProof(page);
  await page.goto("/");
  await page.locator("#file-picker").setInputFiles({
    name: "small-print-pages.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(
      markerPdf([
        { marker: "SMALL", width: 100, height: 100, rotation: 0, color: [0, 102, 153] },
        { marker: "LARGE", width: 200, height: 200, rotation: 0, color: [204, 51, 0] },
      ]),
    ),
  });
  await expect(page.getByRole("button", { name: "Page 2", exact: true })).toBeVisible();

  const viewer = page.locator("vellum-viewer").first();
  // The toolbar uses its default scale. Call the same interactive workflow
  // with the explicit scale to exercise the actual dialog and render path.
  await viewer.evaluate(
    async (element: HTMLElement, url) => {
      const { runInteractivePrint } = (await import(
        url
      )) as typeof import("../../packages/ui/src/controllers/print-interactive.ts");
      element.addEventListener(
        "vellum-print-result",
        (event) => {
          element.dataset.testPrintResult = JSON.stringify(
            (event as CustomEvent<PrintResult>).detail,
          );
        },
        { once: true },
      );
      void runInteractivePrint(element as HTMLElement & InteractivePrintHost, {
        scale: 0.2,
        pixelBudget: { maxTotalPixels: 400, maxPagePixels: 400, minScale: 0.25 },
      });
    },
    `/@fs/${resolve("packages/ui/dist/controllers/print-interactive.js")}`,
  );

  const dialog = page.getByTestId("print-budget-dialog");
  await expect(dialog.getByTestId("print-range-input")).toHaveValue("1");
  await page.screenshot({ path: info.outputPath("print-dialog.png") });
  await expect(dialog).toContainText("Even at minimum scale (0.2x)");
  await expect(dialog.getByText("Suggested range at 0.2x: 1")).toBeVisible();
  await dialog.getByTestId("print-range-input").fill("2");
  await expect(dialog.getByRole("button", { name: "Start print" })).toBeDisabled();
  await dialog.getByTestId("print-range-input").fill("1");
  await dialog.getByRole("button", { name: "Start print" }).click();

  const printProof = page.locator(".print-proof canvas");
  await expect(printProof).toHaveCount(1);
  await expect(printProof).toHaveAttribute("data-source-width", "20");
  await expect(printProof).toHaveAttribute("data-source-height", "20");
  // The proof helper substitutes for the native print dialog. Complete the
  // browser's normal iframe lifecycle after observing its print bitmap.
  await page.locator('iframe[aria-hidden="true"]').evaluate((element: HTMLIFrameElement) => {
    element.contentWindow?.dispatchEvent(new Event("afterprint"));
  });
  await expect(viewer).toHaveAttribute("data-test-print-result", /"status":"printed"/);
  const result = await viewer.evaluate((element: HTMLElement) =>
    JSON.parse(element.dataset.testPrintResult ?? "{}"),
  );
  expect(result).toMatchObject({
    status: "printed",
    printedPages: 1,
    requestedScale: 0.2,
    appliedScale: 0.2,
    totalPixels: 400,
    pageRangeSummary: "1",
  });
  await page.screenshot({ path: info.outputPath("print-proof.png") });
});
