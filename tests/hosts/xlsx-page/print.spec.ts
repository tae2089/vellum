import { expect, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";
import { printFromToolbar, showPrintProof } from "./print-proof";

const styles =
  '<fonts><font/></fonts><fills><fill/><fill><patternFill patternType="solid"><fgColor rgb="FFEE3322"/></patternFill></fill></fills><borders><border/></borders><cellXfs><xf/><xf fillId="1" applyFill="1"/></cellXfs>';

function numericRows(rowCount: number, colCount: number) {
  return `<sheetData>${Array.from({ length: rowCount }, (_, r) => {
    const row = r + 1;
    const cells = Array.from({ length: colCount }, (_, c) => {
      const ref = String.fromCharCode(65 + c) + row;
      return `<c r="${ref}"${row === rowCount ? ' s="1"' : ""}><v>${row * 10 + c}</v></c>`;
    });
    return `<row r="${row}">${cells.join("")}</row>`;
  }).join("")}</sheetData>`;
}

test("300-row sheet prints over multiple readable pages without an explicit break #2946", async ({
  page: p,
}, info) => {
  await showPrintProof(p);
  await openStyledSheet(p, styles, numericRows(300, 6));
  await expect(p.getByRole("button", { name: "Page 2", exact: true })).toHaveCount(0);
  const pages = await printFromToolbar(p);
  const painted = await pages.evaluateAll((canvases: HTMLCanvasElement[]) =>
    canvases.map((canvas) => {
      const data = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height).data;
      let red = 0;
      for (let i = 0; data && i < data.length; i += 4) {
        if (data[i] > 190 && data[i + 1] < 100 && data[i + 2] < 100) red++;
      }
      return { sourceHeight: Number(canvas.dataset.sourceHeight), red };
    }),
  );
  expect(painted.length).toBeGreaterThan(1);
  expect(painted.every(({ sourceHeight }) => sourceHeight < 4000)).toBe(true);
  expect(painted.filter(({ red }) => red > 20)).toEqual([painted.at(-1)]);
  await captureSheet(p, info, 2946);
});

test("print-ready pages follow the workbook orientation rather than sheet shape #2947", async ({
  page: p,
}, info) => {
  await showPrintProof(p);
  for (const [rows, cols, orientation] of [
    [40, 6, "landscape"],
    [6, 20, "portrait"],
  ] as const) {
    await openStyledSheet(
      p,
      styles,
      `${numericRows(rows, cols)}<pageSetup orientation="${orientation}"/>`,
    );
    const proof = await printFromToolbar(p);
    for (const canvas of await proof.all()) {
      await expect(canvas).toHaveAttribute("data-orientation", orientation);
      const width = Number(await canvas.getAttribute("data-source-width"));
      const height = Number(await canvas.getAttribute("data-source-height"));
      expect(width > height ? "landscape" : "portrait").toBe(orientation);
    }
  }
  await captureSheet(p, info, 2947);
});

test("print dialog explains the per-page ceiling without suggesting oversized pages #2948", async ({
  page: p,
}, info) => {
  await openStyledSheet(p, styles, numericRows(90, 6));
  // Isolate the per-page condition without changing allocation or simulating a browser failure.
  await p
    .locator("vellum-viewer")
    .first()
    .evaluate((host) => {
      Object.assign(host, {
        printPixelBudget: { maxTotalPixels: 64_000_000, maxPagePixels: 2_000_000 },
      });
    });
  await p.locator('[data-action="print"]').click();
  const dialog = p.getByTestId("print-budget-dialog");
  await expect(dialog.getByTestId("print-budget-summary")).toContainText(/2\.0+MP per-page limit/);
  await expect(dialog.getByTestId("print-range-input")).toHaveValue("");
  await expect(dialog.getByText("No page fits at 2x.")).toBeVisible();
  await dialog.getByTestId("print-range-input").fill("1");
  await expect(dialog.getByTestId("print-range-error")).toContainText(/2\.0+MP per-page limit/);
  await expect(dialog.getByRole("button", { name: "Start print" })).toBeDisabled();
  await captureSheet(p, info, 2948);
});
