import path from "node:path";
import { expect, test } from "@playwright/test";

const FIXTURE_HWP = path.resolve(process.cwd(), "tests/fixtures/korean-sample.hwp");
const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;

test("an edited HWP exported to PDF shows and finds its Korean text (#2534)", async ({ page }) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await viewer.locator("#file-picker").waitFor({ state: "attached" });

  await page.evaluate(() => {
    const input = document.createElement("input");
    input.type = "file";
    input.id = "hwp-source";
    document.body.append(input);
  });
  await page.locator("#hwp-source").setInputFiles(FIXTURE_HWP);
  const pdf = await page.evaluate(async (url) => {
    const { HwpWasmDocumentAdapter } = await import(url);
    const file = document.querySelector<HTMLInputElement>("#hwp-source")?.files?.[0];
    if (!file) throw new Error("Missing HWP fixture");
    const adapter = new HwpWasmDocumentAdapter();
    try {
      await adapter.load(
        {
          bytes: new Uint8Array(await file.arrayBuffer()),
          fileName: file.name,
          mimeType: "application/x-hwp",
        },
        { assetsPath: "/vellum-assets" },
      );
      await adapter.applyEdit({
        op: "insertParagraph",
        sectionIndex: 0,
        paraIndex: 0,
        text: "수정됨",
      });
      return Array.from((await adapter.exportToPdfBytes()) as Uint8Array);
    } finally {
      adapter.dispose();
    }
  }, apiUrl);

  await viewer.locator("#file-picker").setInputFiles({
    name: "exported.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(pdf),
  });
  const slot = viewer.locator('.page-slot[data-page="0"]');
  await expect(slot.locator(".text-layer")).toContainText("수정됨", { timeout: 20_000 });
  await expect(slot.locator(".text-layer")).toContainText("한글");
  await expect(viewer).not.toContainText("HYGoThic");

  await viewer.getByRole("button", { name: "Search" }).click();
  await viewer.locator(".search-input").fill("수정됨");
  await viewer.locator(".search-input").press("Enter");
  await expect(viewer.locator(".search-count")).toContainText("1 / 1", { timeout: 15_000 });
  const hit = slot.locator(".search-hit.active").first();
  await expect(hit).toBeVisible();

  // The word sits on the page canvas under its search highlight.
  const inkShare = () =>
    hit.evaluate((element) => {
      const canvas = element.closest(".page-slot")?.querySelector("canvas");
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) return 0;
      const area = element.getBoundingClientRect();
      const bounds = canvas.getBoundingClientRect();
      const scale = canvas.width / bounds.width;
      const { data } = ctx.getImageData(
        Math.round((area.left - bounds.left) * scale),
        Math.round((area.top - bounds.top) * scale),
        Math.max(1, Math.round(area.width * scale)),
        Math.max(1, Math.round(area.height * scale)),
      );
      let dark = 0;
      for (let i = 0; i < data.length; i += 4) if ((data[i] ?? 255) < 160) dark++;
      return dark / (data.length / 4);
    });
  await expect.poll(inkShare, { timeout: 15_000 }).toBeGreaterThan(0.05);
});
