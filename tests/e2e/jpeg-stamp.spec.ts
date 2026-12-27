import path from "node:path";
import { expect, test } from "@playwright/test";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import type { Orientation } from "./jpeg-stamp-fixture";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
const fixtureUrl = `/@fs/${path.resolve("tests/e2e/jpeg-stamp-fixture.ts").replaceAll(path.sep, "/")}`;
const orientations: Orientation[] = [1, 2, 3, 4, 5, 6, 7, 8];

// Expected order after the EXIF transform, in row-major order. Testing
// different colors in all four corners distinguishes rotations from mirrors.
const expected = {
  1: ["red", "green", "blue", "amber"],
  2: ["green", "red", "amber", "blue"],
  3: ["amber", "blue", "green", "red"],
  4: ["blue", "amber", "red", "green"],
  5: ["red", "blue", "green", "amber"],
  6: ["blue", "red", "amber", "green"],
  7: ["amber", "green", "blue", "red"],
  8: ["green", "amber", "red", "blue"],
} satisfies Record<Orientation, string[]>;

for (const input of ["bytes", "blob"] as const) {
  test(`JPEG stamp copy from ${input} preserves orientation and omits EXIF and preview (#1138)`, async ({
    page,
  }) => {
    await page.goto("/");
    const results = await page.evaluate(
      async ({ apiUrl, fixtureUrl, input, orientations }) => {
        const api: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
        const fixture: typeof import("./jpeg-stamp-fixture") = await import(fixtureUrl);
        const reports = [];
        for (const orientation of orientations) {
          const bytes = fixture.jpegStampFixture(orientation);
          const original = bytes.slice();
          const source = input === "blob" ? new Blob([original], { type: "image/jpeg" }) : bytes;
          const { imageDataUrl, width, height } = await api.createJpegStampCopy(source);
          const after =
            source instanceof Blob ? new Uint8Array(await source.arrayBuffer()) : source;
          const copy = fixture.imageBytes(imageDataUrl);
          const image = new Image();
          image.src = imageDataUrl;
          await image.decode();
          reports.push({
            orientation,
            original: fixture.metadataFlags(original),
            intact: after.length === original.length && original.every((b, i) => b === after[i]),
            jpeg:
              imageDataUrl.startsWith("data:image/jpeg;base64,") &&
              copy[0] === 255 &&
              copy[1] === 216,
            metadata: fixture.metadataFlags(copy),
            dimensions: [width, height],
            decoded: [image.naturalWidth, image.naturalHeight],
            corners: await fixture.stampCorners(imageDataUrl),
          });
        }
        return reports;
      },
      { apiUrl, fixtureUrl, input, orientations },
    );
    expect(results).toHaveLength(8);
    for (const report of results) {
      const { orientation } = report;
      const flags = { exif: true, device: true, time: true, gps: true, thumbnail: true };
      expect(report.original).toEqual(flags);
      expect(report.intact).toBe(true);
      expect(report.jpeg).toBe(true);
      expect(report.metadata).toEqual({
        exif: false,
        device: false,
        time: false,
        gps: false,
        thumbnail: false,
      });
      expect(report.dimensions, `orientation ${orientation}`).toEqual(
        orientation >= 5 ? [160, 240] : [240, 160],
      );
      expect(report.decoded).toEqual(report.dimensions);
      expect(report.corners, `orientation ${orientation}`).toEqual(expected[orientation]);
    }
  });
}

test("the Worker exports only the stamp copy and preserves its pixels through XFDF and flattened PDF (#1138)", async ({
  page,
}) => {
  await page.goto("/");
  const report = await page.evaluate(
    async ({ apiUrl, fixtureUrl, orientations, pdf }) => {
      const api: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
      const fixture: typeof import("./jpeg-stamp-fixture") = await import(fixtureUrl);
      const client = new api.PdfWorkerClient();
      try {
        await client.init(new URL("/vellum-assets/wasm", location.href).href);
        await client.open(new Uint8Array(pdf), "proof.pdf");
        const stamps = [];
        for (const orientation of orientations) {
          const { imageDataUrl, width, height } = await api.createJpegStampCopy(
            fixture.jpegStampFixture(orientation),
          );
          // Four stamps per US Letter page. Match the pixel and page units
          // exactly so the reopened raster can be sampled independently.
          const i = orientation - 1;
          const pageIndex = Math.floor(i / 4);
          const left = (i % 2 === 0 ? 153 : 459) - width / 2;
          const top = (i % 4 < 2 ? 230 : 540) - height / 2;
          const id = await client.addAnnotation({
            id: `proof-${orientation}`,
            pageIndex,
            rect: { x: left / 612, y: top / 792, width: width / 612, height: height / 792 },
            color: { r: 24, g: 24, b: 24, a: 255 },
            author: null,
            createdAt: null,
            kind: { type: "stamp", label: "PROOF", imageDataUrl },
          });
          stamps.push({
            id,
            pageIndex,
            orientation,
            imageDataUrl,
            box: { left, top, width, height },
          });
        }
        const json = await client.exportAnnotationsJson();
        const xfdf = await client.exportXfdf();
        const xml = new DOMParser().parseFromString(xfdf, "application/xml");
        const urls = Array.from(
          xml.getElementsByTagNameNS("*", "imagedata"),
          (node) => node.textContent?.trim() ?? "",
        );
        await client.clearAnnotations();
        const cleared = (await client.listAnnotations()).length;
        const imported = await client.importXfdf(xfdf);
        const restored = await client.listAnnotations();
        const flattened = await client.saveDocument({ flatten: true });
        await client.close();
        const { pages } = await client.open(flattened, "flattened.pdf");
        const rendered = [];
        for (const { pageIndex, width, height } of pages) {
          if (width !== 612 || height !== 792) throw new Error("Unexpected proof sheet size");
          const pixels = await client.render(pageIndex, width, height, 0);
          for (const stamp of stamps.filter((stamp) => stamp.pageIndex === pageIndex)) {
            rendered.push({
              orientation: stamp.orientation,
              corners: fixture.pixelCorners(pixels, width, stamp.box),
            });
          }
        }
        return {
          jsonCopies: stamps.every((stamp) => json.includes(stamp.imageDataUrl)),
          exported: urls.length,
          xfdfCopies: stamps.every((stamp) => urls.includes(stamp.imageDataUrl)),
          metadata: urls.some((url) => fixture.hasStampMetadata(fixture.imageBytes(url))),
          cleared,
          imported,
          restored: restored.length,
          copiesRestored: stamps.every(({ id, pageIndex, imageDataUrl }) => {
            const item = restored.find((entry) => entry.id === id);
            return (
              item?.pageIndex === pageIndex &&
              item.kind.type === "stamp" &&
              item.kind.imageDataUrl === imageDataUrl
            );
          }),
          pdfMetadata: fixture.hasStampMetadata(flattened),
          pageCount: pages.length,
          rendered,
        };
      } finally {
        client.dispose();
      }
    },
    { apiUrl, fixtureUrl, orientations, pdf: Array.from(buildTextPdf(2)) },
  );
  expect(report).toMatchObject({
    jsonCopies: true,
    exported: 8,
    xfdfCopies: true,
    metadata: false,
    cleared: 0,
    imported: 8,
    restored: 8,
    copiesRestored: true,
    pdfMetadata: false,
    pageCount: 2,
  });
  expect(report.rendered).toEqual(
    orientations.map((orientation) => ({
      orientation,
      corners: expected[orientation],
    })),
  );
});

test("invalid stamp input returns JPEG_STAMP_COPY_FAILED (#1138)", async ({ page }) => {
  await page.goto("/");
  const codes = await page.evaluate(async (url) => {
    const api: typeof import("../../packages/core/src/index.js") = await import(url);
    const inputs = [new Uint8Array(), new Blob(["test document"], { type: "image/jpeg" })];
    const results = [];
    for (const input of inputs) {
      try {
        await api.createJpegStampCopy(input);
        results.push("resolved");
      } catch (error) {
        results.push(error instanceof api.VellumError ? error.code : "unexpected");
      }
    }
    return results;
  }, apiUrl);
  expect(codes).toEqual(["JPEG_STAMP_COPY_FAILED", "JPEG_STAMP_COPY_FAILED"]);
});
