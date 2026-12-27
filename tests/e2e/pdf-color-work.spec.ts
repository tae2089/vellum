import path from "node:path";
import { expect, test } from "@playwright/test";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
const fixtureUrl = `/@fs/${path.resolve("tests/e2e/pdf-color-work-fixture.ts").replaceAll(path.sep, "/")}`;

function checkRgb(actual: number[], expected: number[], label: string) {
  expect(actual, label).toHaveLength(3);
  for (const [channel, value] of expected.entries()) {
    expect(Math.abs(actual[channel] - value), `${label} channel ${channel}`).toBeLessThanOrEqual(2);
  }
}

test("compressed page streams preserve color and the soft mask backdrop after rewriting (#1404)", async ({
  page,
}) => {
  await page.goto("/");
  const result = await page.evaluate(
    async ({ apiUrl, fixtureUrl }) => {
      const api: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
      const { colorWorkPdf }: typeof import("./pdf-color-work-fixture") = await import(fixtureUrl);
      const client = new api.PdfWorkerClient();
      const source = colorWorkPdf();
      const originalBytes = source.slice();
      const width = 540;
      const height = 360;

      async function read(bytes: Uint8Array, save: boolean) {
        const { pages } = await client.open(bytes, "opacity.pdf");
        try {
          if (pages.length !== 1 || pages[0].width !== width || pages[0].height !== height) {
            throw new Error("Unexpected proof sheet dimensions");
          }
          const { fullText } = await client.getPageText(0);
          const pixels = await client.render(0, width, height, 0);
          if (pixels.length !== width * height * 4 || !fullText.includes("Opacity study")) {
            throw new Error("Incomplete proof sheet render or missing title");
          }
          return { pixels, saved: save ? await client.saveDocument() : null };
        } finally {
          await client.close();
        }
      }

      function colors(pixels: Uint8ClampedArray) {
        const rgb = (x: number, y: number) => {
          const offset = 4 * (y * width + x);
          return Array.from(pixels.subarray(offset, offset + 3));
        };
        return {
          paper: rgb(10, 180),
          panel: rgb(45, 180),
          transparent: rgb(126, 180),
          half: rgb(270, 180),
          opaque: rgb(414, 180),
          backgroundKey: rgb(44, 318),
          overlayKey: rgb(169, 318),
        };
      }

      async function roundTrip(bytes: Uint8Array) {
        const { pixels, saved } = await read(bytes, true);
        if (!saved?.length) throw new Error("No saved PDF bytes");
        const reopened = await read(saved, false);
        return {
          pixels,
          samples: colors(reopened.pixels),
          unchanged: pixels.every((channel, index) => reopened.pixels[index] === channel),
        };
      }

      async function convert(space: "grayscale" | "cmyk") {
        const output = api.convertPdfColorSpace(source, space);
        const { samples, unchanged } = await roundTrip(output.bytes);
        const pdf = new TextDecoder("latin1").decode(output.bytes);
        const target = space === "cmyk" ? "DeviceCMYK" : "DeviceGray";
        return {
          samples,
          unchanged,
          converted: output.convertedOperatorCount,
          skipped: output.unconvertedCount,
          warnings: output.warnings.length,
          convertedImage: !pdf.includes("/DeviceRGB") && pdf.includes(`/ColorSpace /${target}`),
        };
      }

      try {
        await client.init(new URL("/vellum-assets/wasm", location.href).href);
        const { pixels: original } = await read(source, false);
        const gray = await convert("grayscale");
        const cmyk = await convert("cmyk");
        const flat = api.flattenPdfTransparency(source);
        const { pixels, samples, unchanged } = await roundTrip(flat.bytes);
        let maxDelta = 0;
        for (let i = 0; i < original.length; i++) {
          maxDelta = Math.max(maxDelta, Math.abs(original[i] - pixels[i]));
        }
        return {
          sourceIntact: originalBytes.every((byte, i) => source[i] === byte),
          original: colors(original),
          gray,
          cmyk,
          flat: {
            samples,
            unchanged,
            flattened: flat.flattenedCount,
            remaining: flat.remainingFindings,
            warnings: flat.warnings.length,
            maxDelta,
          },
        };
      } finally {
        client.dispose();
      }
    },
    { apiUrl, fixtureUrl },
  );

  const { original, cmyk, gray, flat } = result;
  expect(result.sourceIntact).toBe(true);
  for (const conversion of [gray, cmyk]) {
    expect(conversion.converted).toBeGreaterThan(2);
    expect(conversion.skipped).toBe(0);
    expect(conversion.warnings).toBe(0);
    expect(conversion.convertedImage).toBe(true);
    expect(conversion.unchanged).toBe(true);
  }
  expect(flat.unchanged).toBe(true);
  expect(flat.flattened).toBe(1);
  expect(flat.remaining).toBe(0);
  expect(flat.warnings).toBe(0);
  expect(flat.maxDelta).toBeLessThanOrEqual(2);

  for (const sheet of [original, flat.samples]) {
    checkRgb(sheet.panel, [26, 77, 128], "blue panel");
    checkRgb(sheet.half, [141, 123, 89], "amber on blue");
    checkRgb(sheet.opaque, [255, 170, 51], "opaque amber");
  }
  checkRgb(gray.samples.panel, [69, 69, 69], "gray panel");
  checkRgb(gray.samples.half, [124, 124, 124], "gray blend");
  checkRgb(gray.samples.opaque, [179, 179, 179], "gray disc");
  // PDFium applies its own CMYK profile. Use the painted swatches on the same
  // sheet as reference colors for the converted image.
  expect(cmyk.samples.panel[2]).toBeGreaterThan(cmyk.samples.panel[0] + 40);
  expect(cmyk.samples.opaque[0]).toBeGreaterThan(cmyk.samples.opaque[2] + 80);
  expect(cmyk.samples.half[0]).toBeGreaterThan(cmyk.samples.panel[0] + 40);
  expect(cmyk.samples.half[0]).toBeLessThan(cmyk.samples.opaque[0] - 40);
  for (const sheet of [original, gray.samples, cmyk.samples, flat.samples]) {
    checkRgb(sheet.paper, [255, 255, 255], "white margin");
    checkRgb(sheet.transparent, sheet.panel, "zero alpha");
    checkRgb(sheet.panel, sheet.backgroundKey, "opaque background key");
    checkRgb(sheet.opaque, sheet.overlayKey, "opaque overlay key");
  }
});
