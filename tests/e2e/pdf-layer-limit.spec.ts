import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { getMessages } from "../../packages/core/src/i18n.js";
import { layerLimitPdf } from "./pdf-layer-limit-fixture";
import { replaceDocument } from "./replace-document";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
const names = ["Workstations", "Lighting", "Garden"];

async function openViewer(page: Page, locale: "ko" | "en") {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await viewer.evaluate((el, language) => el.setAttribute("locale", language), locale);
  return viewer;
}

async function loadPlan(viewer: Locator, count: number, repeat = 1) {
  const buffer = layerLimitPdf(count, repeat);
  await replaceDocument(viewer, { name: "studio.pdf", mimeType: "application/pdf", buffer });
  const slot = viewer.locator('.page-slot[data-page="0"]');
  await expect(slot.locator(".text-layer")).toContainText("Studio floor plan");
  await expect(slot.locator(".text-layer")).toContainText(`${count} design layers`);
  return viewer.page().evaluate(
    async ({ apiUrl, source }) => {
      const { extractPdfLayers }: typeof import("../../packages/core/src/index.js") = await import(
        apiUrl
      );
      const warnings: { code: string; limit: number }[] = [];
      const layers = extractPdfLayers(new Uint8Array(source), {
        onWarning: (warning) => warnings.push(warning),
      });
      return { layers, warnings };
    },
    { apiUrl, source: Array.from(buffer) },
  );
}

async function openPanel(viewer: Locator) {
  const tools = viewer.locator("vellum-tools-hub");
  await tools.locator('[data-action="toggle-tools-hub"]').click();
  await tools.locator('[data-tool-tab="layers"]').click();
  return tools.locator("vellum-layer-panel");
}

// Read one pixel inside each of the three shapes in the actual rendered page.
async function expectPlan(viewer: Locator, desks: boolean, lights: boolean, garden: boolean) {
  const canvas = viewer.locator('.page-slot[data-page="0"] canvas');
  await expect
    .poll(
      () =>
        canvas.evaluate((node) => {
          const { width, height } = node as HTMLCanvasElement;
          const ctx = (node as HTMLCanvasElement).getContext("2d");
          if (!ctx || !width || !height) return null;
          const palette = {
            desk: [15, 133, 143, 255],
            light: [255, 186, 46, 255],
            plant: [59, 163, 87, 255],
            empty: [242, 247, 247, 255],
          };
          return [115, 342, 490].map((x) => {
            const pixel = ctx.getImageData((width * x) / 612, (height * (792 - 445)) / 792, 1, 1);
            const match = Object.entries(palette).find(([, color]) =>
              color.every((channel, i) => Math.abs(channel - pixel.data[i]) < 10),
            );
            return match?.[0] ?? Array.from(pixel.data);
          });
        }),
      { timeout: 15_000 },
    )
    .toEqual([desks ? "desk" : "empty", lights ? "light" : "empty", garden ? "plant" : "empty"]);
}

test("repeated OCG references appear once in first-seen order and toggle independently (#1487)", async ({
  page,
}) => {
  const viewer = await openViewer(page, "en");
  const { layers, warnings } = await loadPlan(viewer, 3, 2);
  expect(warnings).toEqual([]);
  expect(layers.map(({ name }) => name)).toEqual(names);
  expect(layers.map(({ visible }) => visible)).toEqual([true, false, true]);
  const panel = await openPanel(viewer);
  await expect(panel.locator(".layer-name")).toHaveText(names);
  const [desks, lights, garden] = names.map((name) =>
    panel.getByRole("checkbox", { name, exact: true }),
  );
  await expect(desks).toBeChecked();
  await expect(lights).not.toBeChecked();
  await expect(garden).toBeChecked();
  await expectPlan(viewer, true, false, true);
  await lights.check();
  await expectPlan(viewer, true, true, true);
  await expect(panel.getByRole("status")).toHaveCount(0);
  await desks.uncheck();
  await expectPlan(viewer, false, true, true);
  await expect(panel.locator(".layer-name")).toHaveText(names);
  await expect(desks).not.toBeChecked();
  await expect(lights).toBeChecked();
  await expect(garden).toBeChecked();
});

for (const locale of ["ko", "en"] as const) {
  test(`the ${locale} panel accepts 256 unique layers, reports 257 and recovers on replacement (#1487)`, async ({
    page,
  }) => {
    const ui = getMessages(locale).ui;
    const viewer = await openViewer(page, locale);
    // 512 references still describe just 256 distinct layers.
    const accepted = await loadPlan(viewer, 256, 2);
    expect(accepted.warnings).toEqual([]);
    expect(accepted.layers).toHaveLength(256);
    expect(new Set(accepted.layers.map(({ id }) => id)).size).toBe(256);
    const panel = await openPanel(viewer);
    const status = panel.getByRole("status");
    await expect(panel.getByRole("checkbox")).toHaveCount(256);
    await expect(panel.locator(".layer-name").last()).toHaveText("Plan detail 256");
    await expect(status).toHaveText(ui.hiddenLayersNotice);

    const over = await loadPlan(viewer, 257);
    expect(over.layers).toEqual([]);
    expect(over.warnings).toEqual([{ code: "PDF_LAYER_LIMIT_EXCEEDED", limit: 256 }]);
    await expect(status).toBeVisible();
    await expect(status).toHaveText(ui.layerCountLimit);
    await expect(panel.locator(".layer-item")).toHaveCount(0);
    await expect(panel.getByRole("checkbox")).toHaveCount(0);
    await expect(panel.getByRole("button")).toHaveCount(0);
    expect(await panel.evaluate((el) => (el as unknown as { layers: unknown[] }).layers)).toEqual(
      [],
    );
    await expectPlan(viewer, true, false, true);

    await viewer.locator('[data-action="close-tools-hub"]').click();
    const canvas = viewer.locator('.page-slot[data-page="0"] canvas');
    const width = () => canvas.evaluate((el) => (el as HTMLCanvasElement).width);
    const before = await width();
    await viewer.getByRole("button", { name: ui.zoomIn, exact: true }).click();
    await expect.poll(width).toBeGreaterThan(before);
    await expectPlan(viewer, true, false, true);
    await openPanel(viewer);
    await expect(status).toHaveText(ui.layerCountLimit);

    const next = await loadPlan(viewer, 3);
    expect(next.warnings).toEqual([]);
    await expect(panel.locator(".layer-name")).toHaveText(names);
    await expect(status).toHaveText(ui.hiddenLayersNotice);
    await panel.getByRole("checkbox", { name: "Lighting", exact: true }).check();
    await expectPlan(viewer, true, true, true);
    await expect(status).toHaveCount(0);
  });
}
