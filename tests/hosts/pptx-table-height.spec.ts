import { expect, test } from "@playwright/test";
import { mockPrinting, type PrintSnapshot } from "../e2e/mock-printing";
import { button } from "./edit-fixture";
import { captureSlide, cell, fill, openSlide, row, table } from "./pptx-table-fixture";

test("PPTX long cell grows and search follows wrapped lines #2437", async ({ page: p }, info) => {
  await mockPrinting(p);
  const first = row(cell("이 칸은 글이 길어서 행이 저절로 늘어나야 합니다", fill("FFFF00")), 24);
  const second = row(cell("Next", fill("0000FF")), 24);
  const canvas = await openSlide(p, table(first + second, [80], 48));
  await button(p, "Search").click();
  await p.locator(".search-input").fill("저절로");
  await p.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
  await expect(p.locator(".search-count")).toContainText("1 / 1");
  const active = p.locator(".search-hit.active").first();
  await expect(active).toBeVisible();
  await captureSlide(p, info, 2437);
  const slide = await canvas.boundingBox();
  if (!slide) throw new Error("Missing slide");
  // A soft wrap may split the Korean query over two lines.
  const hits = await p
    .locator(".search-hit.active")
    .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON()));
  const y = Math.max(...hits.map((hit) => ((hit.bottom - slide.y) * 405) / slide.height));
  expect(y).toBeGreaterThan(64);
  const ink = await canvas.evaluate(
    (c: HTMLCanvasElement, { hits, slide }) => {
      const ctx = c.getContext("2d");
      if (!ctx) return false;
      const s = c.width / slide.width;
      return hits.every((hit) => {
        const bytes = ctx.getImageData(
          (hit.left - slide.x) * s,
          (hit.top - slide.y) * s,
          hit.width * s,
          hit.height * s,
        ).data;
        for (let i = 0; i < bytes.length; i += 4)
          if (bytes[i] < 120 && bytes[i + 1] < 120 && bytes[i + 2] < 120) return true;
        return false;
      });
    },
    { hits, slide },
  );
  expect(ink).toBe(true);
  const snapshot = await p.evaluateHandle(() => ({
    frame: new Promise<Blob>((resolve) =>
      window.addEventListener(
        "test-print",
        (event) =>
          resolve(
            fetch((event as CustomEvent<PrintSnapshot>).detail.sources[0]).then((r) => r.blob()),
          ),
        { once: true },
      ),
    ),
  }));
  await p.locator('[data-action="print"]').click();
  const pixels = await snapshot.evaluate(async ({ frame }) => {
    const image = await createImageBitmap(await frame);
    const c = document.createElement("canvas");
    c.width = image.width;
    c.height = image.height;
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("No canvas");
    ctx.drawImage(image, 0, 0);
    const s = c.width / 720;
    const bytes = ctx.getImageData(
      Math.ceil(45 * s),
      Math.ceil(68 * s),
      Math.floor(65 * s),
      Math.floor(16 * s),
    ).data;
    image.close();
    let ink = 0,
      fill = 0;
    for (let i = 0; i < bytes.length; i += 4) {
      if (bytes[i] < 120 && bytes[i + 1] < 120 && bytes[i + 2] < 120) ink++;
      if (bytes[i] > 220 && bytes[i + 1] > 220 && bytes[i + 2] < 30) fill++;
    }
    return { ink, fill };
  });
  expect(pixels.ink).toBeGreaterThan(10);
  expect(pixels.fill).toBeGreaterThan(100);
  const next = await canvas.evaluate((c: HTMLCanvasElement) => {
    const s = c.width / 720;
    const column = c.getContext("2d")?.getImageData(Math.round(114 * s), 0, 1, c.height).data;
    if (!column) return 0;
    for (let i = 0; i < column.length; i += 4)
      if (column[i] < 30 && column[i + 2] > 220) return i / 4 / s;
    return 0;
  });
  expect(next).toBeGreaterThan(y);
});
