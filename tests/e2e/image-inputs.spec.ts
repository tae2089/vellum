import path from "node:path";
import { expect, test } from "@playwright/test";
import { createImageSample } from "./image-inputs-fixture";

const core = path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/");
const formats = ["gif", "webp", "jpeg", "png"] as const;
const inputs = ["typed File", "raw Uint8Array", "untyped Blob", "extension-only File"] as const;

// Sample flat regions away from JPEG edges, in sky, sun, mountain, shore and lake order.
const colors = [
  [251, 224, 184],
  [251, 82, 63],
  [20, 82, 184],
  [20, 82, 63],
  [20, 224, 184],
];

for (const format of formats) {
  for (const input of inputs) {
    test(`${format.toUpperCase()} keeps its MIME type and pixels as ${input} (#1401)`, async ({
      page,
    }) => {
      await page.goto("/");
      const sample = await page.evaluate(createImageSample, format);
      const result = await page.evaluate(
        async ({ api, sample, input }) => {
          const { VellumEngine }: typeof import("../../packages/core/src/index.js") = await import(
            api
          );
          const bytes = Uint8Array.from(atob(sample.base64), (char) => char.charCodeAt(0));
          const typed = new File([bytes], "lake", { type: sample.mimeType });
          const sources = {
            "typed File": typed,
            "raw Uint8Array": bytes,
            "untyped Blob": new Blob([bytes]),
            "extension-only File": new File([bytes], sample.name),
          };
          const engine = new VellumEngine();
          const canvas = document.createElement("canvas");
          try {
            const info = await engine.load(sources[input]);
            await engine.renderPage(0, canvas, { scale: 1, devicePixelRatio: 1 });
            const ctx = canvas.getContext("2d");
            if (!ctx) throw new Error("Missing 2D context");
            const { width, height } = canvas;
            const pixels = ctx.getImageData(0, 0, width, height).data;
            const samples = [
              [20, 20],
              [228, 53],
              [90, 70],
              [10, 100],
              [155, 144],
            ] as const;
            const colors = samples.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data));

            // Compare every channel with a fresh native decode of the explicitly typed file.
            const reference = await createImageBitmap(typed);
            try {
              ctx.clearRect(0, 0, width, height);
              ctx.drawImage(reference, 0, 0);
              const expected = ctx.getImageData(0, 0, width, height).data;
              const firstMismatch = pixels.findIndex((value, i) => value !== expected[i]);
              return {
                mimeType: info.mimeType,
                pageCount: info.pageCount,
                pages: info.pages,
                width,
                height,
                colors,
                firstMismatch,
              };
            } finally {
              reference.close();
            }
          } finally {
            engine.dispose();
          }
        },
        { api: `/@fs/${core}`, sample, input },
      );

      expect(result).toMatchObject({
        mimeType: `image/${format}`,
        pageCount: 1,
        pages: [{ pageIndex: 0, width: 320, height: 180, rotation: 0 }],
        width: 320,
        height: 180,
        firstMismatch: -1,
      });
      const tolerance = format === "jpeg" ? 12 : 3;
      colors.forEach((rgb, i) => {
        const color = result.colors[i] ?? [];
        expect(color[3]).toBe(255);
        rgb.forEach((value, channel) => {
          expect(Math.abs((color[channel] ?? -255) - value)).toBeLessThanOrEqual(tolerance);
        });
      });
    });
  }
}
