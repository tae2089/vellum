import { resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { MeasurementItem } from "../../packages/core/src/measurement.ts";
import type { VellumMeasurementLayerElement } from "../../packages/ui/src/components/measurement-layer.ts";

const coreModuleUrl = `/@fs/${resolve("packages/core/dist/index.js")}`;

const records: MeasurementItem[] = [
  { pageIndex: 0, pixelsPerUnit: 1000, label: "Page 1 · reference scale" },
  { pageIndex: 0, pixelsPerUnit: 1, label: "Page 1 · other scale" },
  { pageIndex: 1, pixelsPerUnit: 10, label: "Page 2 · other scale" },
].map(({ pageIndex, pixelsPerUnit, label }, index) => ({
  id: "k",
  kind: "distance",
  pageIndex,
  points: [
    { x: 160, y: 85 + 90 * index },
    { x: 440, y: 85 + 90 * index },
  ],
  scale: { pixelsPerUnit, unit: "m" },
  label,
}));

async function mountMeasurements(page: Page, imported: boolean) {
  await page.goto("/");
  const layer = `/@fs/${resolve("packages/ui/dist/components/measurement-layer.js")}`;
  await page.evaluate(
    async ({ core, layer, records, imported }) => {
      await import(layer);
      const { importMeasurementsJson } = (await import(
        core
      )) as typeof import("../../packages/core/src/index.ts");
      const element = document.createElement(
        "vellum-measurement-layer",
      ) as VellumMeasurementLayerElement;
      element.style.width = "min(640px, 95vw)";
      element.style.height = "420px";
      element.style.margin = "24px auto";
      element.referenceScale = { pixelsPerUnit: 1000, unit: "m" };
      element.measurements = imported
        ? importMeasurementsJson(JSON.stringify({ version: 1, measurements: records }))
        : records;
      document.body.replaceChildren(element);
    },
    { core: coreModuleUrl, layer, records, imported },
  );
  return page.locator("vellum-measurement-layer");
}

for (const imported of [false, true]) {
  test(`keeps same- and cross-page measurement IDs separate with ${imported ? "JSON import" : "direct input"} #4272`, async ({
    page,
  }) => {
    const layer = await mountMeasurements(page, imported);
    const shapes = layer.locator(".measurement-item");
    await expect(shapes).toHaveCount(3);
    expect(
      await shapes.evaluateAll((groups) =>
        groups.map((group) => ({
          id: group.getAttribute("data-measurement-id"),
          status: group.getAttribute("data-scale-status"),
        })),
      ),
    ).toEqual([
      { id: "k", status: "match" },
      { id: "k~2", status: "mismatch" },
      { id: "k~3", status: "mismatch" },
    ]);
    const selected = await layer.evaluate(async (element: VellumMeasurementLayerElement, url) => {
      const { buildMeasurementShareSummary } = (await import(
        url
      )) as typeof import("../../packages/core/src/index.ts");
      return element.measurements.map(({ id, pageIndex }) => ({
        id,
        pageIndex,
        values: buildMeasurementShareSummary(element.measurements, [id]).items.map(
          ({ value }) => value,
        ),
      }));
    }, coreModuleUrl);
    expect(selected).toEqual([
      { id: "k", pageIndex: 0, values: [0.28] },
      { id: "k~2", pageIndex: 0, values: [280] },
      { id: "k~3", pageIndex: 1, values: [28] },
    ]);
  });
}
