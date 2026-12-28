import { expect, test } from "@playwright/test";
import { button } from "../edit-fixture";
import { chartSeries, openChart } from "./chart-fixture";
import { roundedChartDocx } from "./rounded-chart-docx";

const fill =
  '<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="F0B940"/></a:gs><a:gs pos="100000"><a:srgbClr val="8BCBF6"/></a:gs></a:gsLst><a:path path="circle"><a:fillToRect l="20000" r="80000" t="20000" b="80000"/></a:path></a:gradFill>';

test("#3750 PPTX draws the path gradient around its off-center focus", async ({ page }) => {
  const canvas = await openChart(
    page,
    `<c:lineChart>${chartSeries([3, 3], "112A56")}</c:lineChart>`,
    500,
    300,
    "",
    `<c:spPr>${fill}</c:spPr>`,
  );
  const pixels = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    const scale = c.width / 720;
    return [140, 527].map((x) =>
      Array.from(ctx.getImageData(Math.round(x * scale), Math.round(100 * scale), 1, 1).data),
    );
  });
  expect(pixels[0]?.[0]).toBeGreaterThan(220);
  expect(pixels[0]?.[2]).toBeLessThan(100);
  expect(pixels[1]?.[0]).toBeLessThan(160);
  expect(pixels[1]?.[2]).toBeGreaterThan(225);
});

test("#3750 a DOCX export preserves curved multicolor contours in the reopened PDF", async ({
  page,
}) => {
  await page.goto("/");
  const picker = page.locator("#file-picker");
  await picker.setInputFiles({ name: "chart.docx", mimeType: "", buffer: roundedChartDocx(fill) });
  await expect(button(page, "Page 1")).toBeVisible();
  const pdf = Buffer.from(
    await page
      .locator("vellum-viewer")
      .first()
      .evaluate(async (host) =>
        Array.from(
          await (
            host as HTMLElement & { saveDocument(options: { format: "pdf" }): Promise<Uint8Array> }
          ).saveDocument({ format: "pdf" }),
        ),
      ),
  );
  await picker.setInputFiles({ name: "chart.pdf", mimeType: "application/pdf", buffer: pdf });
  await expect(button(page, "Save PDF")).toBeEnabled();
  await expect(page.locator(".viewport canvas").first()).toBeVisible();
  const curves = pdf.toString().match(/^\d\.\d{3} \d\.\d{3} \d\.\d{3} rg .* c .* f$/gm) ?? [];
  expect(new Set(curves.map((line) => line.split(" rg ")[0])).size).toBeGreaterThan(20);
});
