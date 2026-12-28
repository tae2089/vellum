import { expect, test } from "@playwright/test";
import { captureSlide, fill, openSlide } from "../pptx-table-fixture";
import { shape } from "./shape-fixture";

test("#2482 renders outline, oval, diamond and stealth markers at distinct sizes", async ({
  page,
}, info) => {
  const variants = [
    ["arrow", "lg"],
    ["oval", "lg"],
    ["diamond", "lg"],
    ["stealth", "lg"],
    ["diamond", "sm"],
  ];
  const xml = variants
    .map(([type, size], i) =>
      shape(
        40,
        50 + 50 * i,
        `<a:ln w="50800">${fill("C00000")}<a:tailEnd type="${type}" w="${size}" len="${size}"/></a:ln>`,
        "line",
        120,
        0,
      ),
    )
    .join("");
  const canvas = await openSlide(page, xml);
  const marks = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing slide context");
    const s = c.width / 720;
    return Array.from({ length: 5 }, (_, i) => {
      const pixels = ctx.getImageData(
        Math.round(130 * s),
        Math.round((32 + 50 * i) * s),
        Math.round(36 * s),
        Math.round(36 * s),
      );
      let signature = "";
      let extent = 0;
      for (let row = 0; row < pixels.height; row++) {
        for (let col = 0; col < pixels.width; col++) {
          const ink = (pixels.data[4 * (row * pixels.width + col) + 1] ?? 255) < 120;
          signature += ink ? "1" : "0";
          if (ink) extent = Math.max(extent, Math.abs(row - pixels.height / 2) / s);
        }
      }
      return { signature, extent };
    });
  });
  expect(new Set(marks.slice(0, 4).map((m) => m.signature)).size).toBe(4);
  expect((marks[2]?.extent ?? 0) - (marks[4]?.extent ?? 0)).toBeGreaterThan(4);
  await captureSlide(page, info, 2482);
});
