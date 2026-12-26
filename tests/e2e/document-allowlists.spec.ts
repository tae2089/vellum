import { expect, test } from "@playwright/test";
import { blockArtworkRequests, core, renderDocumentPreview } from "./document-allowlists-fixture";

test("document SVG retains its text and chart without external images or paints (#1162)", async ({
  page,
}) => {
  const { result, attempts } = await renderDocumentPreview(page);
  const preview = page.locator("body > svg");
  await expect(preview).toBeInViewport();
  await expect(preview.locator("text")).toHaveText([
    "Quarterly plan",
    "Planning",
    "Design",
    "Delivery",
  ]);
  expect(result).toEqual({
    externalReferences: false,
    lines: ["Quarterly plan", "Planning", "Design", "Delivery"].map((label) => ({
      label,
      laidOut: true,
    })),
    width: 480,
    height: 252,
    titlePainted: true,
    heading: [20, 43, 78, 255],
    circle: [46, 196, 182, 255],
    progress: [43, 96, 187, 255],
  });
  expect(attempts()).toBe(0);
});

test("the public PDF action policy permits local navigation and HTTPS links only for known actions (#1162)", async ({
  page,
}) => {
  const attempts = await blockArtworkRequests(page);
  await page.goto("/");
  const decisions = await page.evaluate(async (api) => {
    const { isForbiddenPdfAction }: typeof import("../../packages/core/src/index.js") =
      await import(api);
    const url = "https://artwork.invalid/plan.pdf";
    return {
      page: isForbiddenPdfAction({ type: "GoTo" }),
      link: isForbiddenPdfAction({ type: "URI", url }),
      unrecognized: isForbiddenPdfAction({ type: "Preview", url }),
    };
  }, core);
  expect(decisions).toEqual({ page: false, link: false, unrecognized: true });
  expect(attempts()).toBe(0);
});
