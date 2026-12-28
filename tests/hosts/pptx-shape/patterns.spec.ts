import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { shape } from "./shape-fixture";

test("#2801 confetti, brick, diamond, grid, and wave swatches render distinctly", async ({
  page,
}, info) => {
  const names = [
    "smConfetti",
    "lgConfetti",
    "horzBrick",
    "diagBrick",
    "solidDmnd",
    "openDmnd",
    "dotDmnd",
    "diagCross",
    "wave",
    "zigZag",
    "smGrid",
    "lgGrid",
    "dashHorz",
    "dashVert",
    "plaid",
    "weave",
  ];
  const origins = names.map((_, i) => [40 + 80 * (i % 8), 40 + 80 * Math.floor(i / 8)] as const);
  const xml = names
    .map((name, i) => {
      const [x, y] = origins[i] ?? [0, 0];
      return shape(
        x,
        y,
        `<a:pattFill prst="${name}"><a:fgClr><a:srgbClr val="C00000"/></a:fgClr><a:bgClr><a:srgbClr val="FFF2CC"/></a:bgClr></a:pattFill>`,
        "rect",
        64,
        64,
      );
    })
    .join("");
  const canvas = await openSlide(page, xml);
  const signatures = await canvas.evaluate((c: HTMLCanvasElement, origins) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing slide context");
    const scale = c.width / 720;
    return origins.map(([x, y]) => {
      const size = Math.round(48 * scale);
      const { data } = ctx.getImageData(
        Math.round((x + 8) * scale),
        Math.round((y + 8) * scale),
        size,
        size,
      );
      let signature = "";
      for (let i = 1; i < data.length; i += 4) signature += (data[i] ?? 255) < 130 ? "1" : "0";
      return signature;
    });
  }, origins);
  expect(signatures.every((sig) => sig.includes("1") && sig.includes("0"))).toBe(true);
  expect(new Set(signatures).size).toBe(names.length);
  await captureSlide(page, info, 2801);
});
