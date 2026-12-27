import path from "node:path";
import { expect, test } from "@playwright/test";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
const fixtureUrl = `/@fs/${path.resolve("tests/e2e/pdf-image-placement-fixture.ts").replaceAll(path.sep, "/")}`;

for (const compressed of [false, true]) {
  const label = compressed ? "Flate RGB (async)" : "raw RGB (sync)";
  test(`${label} uses the placement inside compressed page content at 150 dpi (#1434)`, async ({
    page,
  }) => {
    await page.goto("/");
    const result = await page.evaluate(
      async ({ apiUrl, fixtureUrl, compressed }) => {
        const api: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
        const { imagePlacementPdf }: typeof import("./pdf-image-placement-fixture") = await import(
          fixtureUrl
        );
        const source = imagePlacementPdf(compressed);
        const input = source.slice();
        const client = new api.PdfWorkerClient();

        // Measure the fixture's image between the stream delimiters, independently
        // of both the SDK's stream parser and the declared PDF length.
        async function imageInfo(bytes: Uint8Array) {
          const text = new TextDecoder("latin1").decode(bytes);
          const match = /\n5 0 obj\s*(<<[^>]+>>)\s*stream\r?\n/.exec(text);
          if (!match || !/\/Subtype\s*\/Image\b/.test(match[1])) throw new Error("Missing image");
          const dict = match[1];
          const start = match.index + match[0].length;
          const end = text.indexOf("\nendstream\nendobj", start);
          if (end <= start) throw new Error("Missing image data");
          const lengths = Array.from(dict.matchAll(/\/Length\s+([^/>]+)/g), (m) => m[1].trim());
          const compressed = /\/Filter\s*\/FlateDecode\b/.test(dict);
          const data = bytes.slice(start, end);
          let decoded = data.byteLength;
          if (compressed) {
            const stream = new Blob([data])
              .stream()
              .pipeThrough(new DecompressionStream("deflate"));
            decoded = (await new Response(stream).arrayBuffer()).byteLength;
          }
          return {
            width: Number(/\/Width\s+(\d+)/.exec(dict)?.[1]),
            height: Number(/\/Height\s+(\d+)/.exec(dict)?.[1]),
            compressedPlacement: /\n4 0 obj\s*<<[^>]*\/Filter\s*\/FlateDecode\b/.test(text),
            compressed,
            lengths,
            actual: data.byteLength,
            indirectLength: Number(/\n6 0 obj\s*(\d+)\s*endobj/.exec(text)?.[1] ?? 0),
            decoded,
          };
        }

        async function render(bytes: Uint8Array, save = false) {
          const { pages } = await client.open(bytes, "proof.pdf");
          try {
            if (pages.length !== 1 || pages[0].width !== 540 || pages[0].height !== 360) {
              throw new Error("Unexpected page size");
            }
            const { fullText } = await client.getPageText(0);
            const pixels = await client.render(0, 540, 360, 0);
            if (!fullText.includes("Gradient proof") || pixels.length !== 540 * 360 * 4) {
              throw new Error("Incomplete proof sheet");
            }
            return { pixels, saved: save ? await client.saveDocument() : null };
          } finally {
            await client.close();
          }
        }

        // A white border separates the image from the rest of the artwork.
        // Check the exact 144 x 96 pixel footprint and the colors across it.
        function proof(pixels: Uint8ClampedArray) {
          function rgb(x: number, y: number) {
            const start = (540 * y + x) * 4;
            return Array.from(pixels.subarray(start, start + 3));
          }
          let misplaced = 0;
          for (let y = 127; y < 233; y++) {
            for (let x = 193; x < 347; x++) {
              const inside = x >= 198 && x < 342 && y >= 132 && y < 228;
              if (inside !== rgb(x, y).some((channel) => channel < 240)) misplaced++;
            }
          }
          return {
            misplaced,
            colors: [rgb(198, 132), rgb(341, 132), rgb(198, 227), rgb(341, 227), rgb(270, 180)],
          };
        }

        try {
          await client.init(new URL("/vellum-assets/wasm", location.href).href);
          const original = await render(source);
          const options = { downsampleDpi: 150 };
          const result = compressed
            ? await api.optimizePdfBytesAsync(source, options)
            : api.optimizePdfBytes(source, options);
          const optimized = await render(result.bytes, true);
          if (!optimized.saved?.length) throw new Error("Missing PDFium save");
          const reopened = await render(optimized.saved);
          let maxDelta = 0;
          for (let i = 0; i < original.pixels.length; i++) {
            maxDelta = Math.max(maxDelta, Math.abs(original.pixels[i] - optimized.pixels[i]));
          }
          return {
            original: await imageInfo(source),
            optimized: await imageInfo(result.bytes),
            reduced: result.bytes.length < source.length,
            sourceIntact: input.every((byte, i) => source[i] === byte),
            downsampled: result.downsampledImageCount,
            warnings: result.warnings?.length ?? 0,
            maxDelta,
            before: proof(original.pixels),
            after: proof(reopened.pixels),
            saveMatches: optimized.pixels.every((channel, i) => reopened.pixels[i] === channel),
          };
        } finally {
          client.dispose();
        }
      },
      { apiUrl, fixtureUrl, compressed },
    );

    expect(result.sourceIntact).toBe(true);
    expect(result.original).toMatchObject({
      width: 720,
      height: 480,
      compressedPlacement: true,
      compressed,
      lengths: ["6 0 R"],
      decoded: 720 * 480 * 3,
    });
    expect(result.original.indirectLength).toBe(result.original.actual);
    expect(result.downsampled).toBe(1);
    expect(result.warnings).toBe(0);
    expect(result.reduced).toBe(true);
    expect(result.optimized).toMatchObject({
      width: 300,
      height: 200,
      compressed: true,
      lengths: [String(result.optimized.actual)],
      decoded: 300 * 200 * 3,
    });
    expect(result.saveMatches).toBe(true);
    expect(result.maxDelta).toBeLessThanOrEqual(4);
    const expected = [
      [13, 177, 215],
      [29, 85, 247],
      [231, 149, 73],
      [247, 57, 105],
      [131, 116, 160],
    ];
    for (const sheet of [result.before, result.after]) {
      expect(sheet.misplaced).toBe(0);
      for (const [i, color] of sheet.colors.entries()) {
        for (const [j, channel] of color.entries()) {
          expect(Math.abs(channel - expected[i][j])).toBeLessThanOrEqual(4);
        }
      }
    }
  });
}
