import path from "node:path";
import { expect, type Page, test } from "@playwright/test";

const PDF_FIXTURE = path.resolve(process.cwd(), "tests/fixtures/korean-sample.pdf");
const DOCX_FIXTURE = path.resolve(process.cwd(), "tests/fixtures/rich-korean-sample.docx");

async function countPaneNonWhitePixels(page: Page, pane: "primary" | "secondary"): Promise<number> {
  return page.evaluate((targetPane) => {
    const ws = document.querySelector("vellum-workspace");
    const viewer = ws?.shadowRoot?.querySelector(`vellum-viewer[data-pane="${targetPane}"]`);
    const canvas = viewer?.shadowRoot?.querySelector<HTMLCanvasElement>(
      '.page-slot[data-page="0"] canvas',
    );
    if (!canvas || canvas.width === 0 || canvas.height === 0) return 0;
    const ctx = canvas.getContext("2d");
    if (!ctx) return 0;
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let count = 0;
    for (let i = 0; i < data.length; i += 16) {
      if (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245) count++;
    }
    return count;
  }, pane);
}

test("mounts vellum-workspace, adds tabs, toggles Split View, and renders PDF + DOCX side-by-side", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.goto("/");
  await page.waitForFunction(() => Boolean(customElements.get("vellum-workspace")));

  await page.evaluate(() => {
    const root = document.getElementById("root");
    if (root) {
      root.innerHTML = "";
      const ws = document.createElement("vellum-workspace");
      ws.style.width = "100vw";
      ws.style.height = "100vh";
      ws.setAttribute("assets-path", "/vellum-assets");
      root.appendChild(ws);
    }
  });

  const ws = page.locator("vellum-workspace");
  await expect(ws).toBeVisible();

  await ws.locator('button[data-action="add-tab"]').click();
  await expect(ws.locator('.tab-bar [role="tab"]')).toHaveCount(2);

  await ws.locator('button[data-action="toggle-split"]').click();
  const primary = ws.locator('vellum-viewer[data-pane="primary"]');
  const secondary = ws.locator('vellum-viewer[data-pane="secondary"]');
  await expect(primary).toBeVisible();
  await expect(secondary).toBeVisible();

  await primary.locator("#file-picker").setInputFiles(PDF_FIXTURE);
  await secondary.locator("#file-picker").setInputFiles(DOCX_FIXTURE);

  await expect
    .poll(async () => countPaneNonWhitePixels(page, "primary"), { timeout: 15_000 })
    .toBeGreaterThan(50);
  await expect
    .poll(async () => countPaneNonWhitePixels(page, "secondary"), { timeout: 15_000 })
    .toBeGreaterThan(50);

  expect(pageErrors).toEqual([]);
});
