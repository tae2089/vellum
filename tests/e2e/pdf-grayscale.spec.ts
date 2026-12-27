import path from "node:path";
import { expect, test } from "@playwright/test";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
const fixtureUrl = `/@fs/${path.resolve("tests/e2e/pdf-grayscale-fixture.ts").replaceAll(path.sep, "/")}`;

function expectColor(actual: number[], expected: number[]) {
  expect(actual).toHaveLength(3);
  for (const [i, value] of expected.entries()) {
    expect(Math.abs(actual[i] - value)).toBeLessThanOrEqual(2);
  }
}

for (const unsupported of [false, true]) {
  const variant = unsupported ? "preserves Indexed ink with a warning" : "needs no warnings";
  test(`CMYK, Separation and inline RGB render gray after saving and reopening, ${variant} (#1435)`, async ({
    page,
  }) => {
    await page.goto("/");
    const result = await page.evaluate(
      async ({ apiUrl, fixtureUrl, unsupported }) => {
        const api: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
        const { grayscalePdf }: typeof import("./pdf-grayscale-fixture") = await import(fixtureUrl);
        const client = new api.PdfWorkerClient();
        const input = grayscalePdf(unsupported);
        const original = input.slice();
        const width = 540;
        const height = 360;

        async function render(bytes: Uint8Array, save = false) {
          const { pages } = await client.open(bytes, "inks.pdf");
          try {
            if (pages.length !== 1 || pages[0].width !== width || pages[0].height !== height) {
              throw new Error("Unexpected proof sheet size");
            }
            const { fullText } = await client.getPageText(0);
            const pixels = await client.render(0, width, height, 0);
            if (!fullText.includes("Color proof") || pixels.length !== width * height * 4) {
              throw new Error("Missing title or incomplete render");
            }
            return { pixels, saved: save ? await client.saveDocument() : null };
          } finally {
            await client.close();
          }
        }

        function inspect(pixels: Uint8ClampedArray) {
          function sample(x: number, y: number) {
            const offset = 4 * (width * y + x);
            return Array.from(pixels.subarray(offset, offset + 3));
          }
          let coloredPixels = 0;
          for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
              // Only the unsupported control may retain color.
              if (unsupported && x >= 36 && x < 52 && y >= 310 && y < 326) continue;
              const i = 4 * (width * y + x);
              const r = pixels[i];
              const g = pixels[i + 1];
              const b = pixels[i + 2];
              if (Math.max(r, g, b) - Math.min(r, g, b) > 1) coloredPixels++;
            }
          }
          return {
            cmyk: sample(126, 180),
            spot: sample(270, 180),
            inline: sample(414, 180),
            chip: sample(44, 318),
            panel: sample(54, 180),
            coloredPixels,
          };
        }

        try {
          await client.init(new URL("/vellum-assets/wasm", location.href).href);
          const before = await render(input);
          const output = api.convertPdfColorSpace(input, "grayscale");
          const converted = await render(output.bytes, true);
          if (!converted.saved?.length) throw new Error("Missing PDFium save");
          const reopened = await render(converted.saved);
          return {
            before: inspect(before.pixels),
            after: inspect(reopened.pixels),
            savedMatch: converted.pixels.every((value, i) => value === reopened.pixels[i]),
            inputIntact: original.every((value, i) => value === input[i]),
            converted: output.convertedOperatorCount,
            unconverted: output.unconvertedCount,
            warnings: output.warnings.filter((warning) => warning.trim().length > 0).length,
          };
        } finally {
          client.dispose();
        }
      },
      { apiUrl, fixtureUrl, unsupported },
    );

    const { before, after } = result;
    expect(result.inputIntact).toBe(true);
    expect(result.savedMatch).toBe(true);
    expect(result.converted).toBeGreaterThanOrEqual(3);
    // PDFium uses a device profile for CMYK. The process-blue swatch must
    // be blue before conversion and a visible midtone after conversion.
    expect(before.cmyk[2]).toBeGreaterThan(before.cmyk[0] + 80);
    expect(before.cmyk[1]).toBeGreaterThan(before.cmyk[0] + 40);
    expectColor(before.spot, [240, 51, 82]);
    expectColor(before.inline, [246, 177, 45]);
    expect(before.coloredPixels).toBeGreaterThan(20_000);
    expect(after.coloredPixels).toBe(0);
    expect(after.cmyk[0]).toBeGreaterThan(100);
    expect(after.cmyk[0]).toBeLessThan(170);
    expectColor(after.spot, [93, 93, 93]);
    expectColor(after.inline, [182, 182, 182]);
    expect(after.panel).toEqual(before.panel);
    expect(after.chip).toEqual(before.chip);
    if (unsupported) {
      expectColor(before.chip, [22, 181, 120]);
      expect(result.unconverted).toBeGreaterThan(0);
      expect(result.warnings).toBeGreaterThan(0);
    } else {
      expect(result.unconverted).toBe(0);
      expect(result.warnings).toBe(0);
    }
  });
}
