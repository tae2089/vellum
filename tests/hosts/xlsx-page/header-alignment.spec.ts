import { expect, test } from "@playwright/test";
import { fixtureWorkbookBytes } from "../../../packages/core/tests/xlsx-workbook-fixture";
import { captureSheet } from "../xlsx-style-fixture";
import { printFromToolbar, showPrintProof } from "./print-proof";

const margins =
  '<pageMargins left="2" right="0.7" top="0.85" bottom="0.85" header="0.3" footer="0.3"/>';
const header = (attr: string) =>
  `<headerFooter ${attr}><oddHeader>&amp;L&amp;26&amp;K1D4ED8활동 보고서</oddHeader></headerFooter>`;

test("print headers respect the saved choice to ignore worksheet side margins #3553", async ({
  page,
}, info) => {
  await showPrintProof(page);
  const bytes = fixtureWorkbookBytes([
    { name: "종이 기준", rows: [["검토 내역"]], tail: margins + header('alignWithMargins="0"') },
    { name: "여백 기준", rows: [["검토 내역"]], tail: margins + header("") },
  ]);
  await page.goto("/");
  await page.locator("#file-picker").setInputFiles({
    name: "margins.xlsx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(bytes),
  });
  await expect(page.locator('.page-slot[data-page="0"] canvas').first()).toBeVisible();
  const papers = await printFromToolbar(page);
  await expect(papers).toHaveCount(2);
  const blueStart = (canvas: HTMLCanvasElement) => {
    const scan = canvas.getContext("2d")?.getImageData(0, 5, canvas.width, 15).data;
    if (!scan) return canvas.width;
    let leftmost = canvas.width;
    for (let i = 0; i < scan.length; i += 4) {
      if (scan[i + 2] > scan[i] + 65 && scan[i + 2] > scan[i + 1] + 55) {
        leftmost = Math.min(leftmost, (i / 4) % canvas.width);
      }
    }
    return leftmost;
  };
  await expect.poll(() => papers.first().evaluate(blueStart)).toBeLessThan(30);
  await expect.poll(() => papers.nth(1).evaluate(blueStart)).toBeGreaterThan(40);
  await expect.poll(() => papers.nth(1).evaluate(blueStart)).toBeLessThan(60);
  await captureSheet(page, info, 3553);
});
