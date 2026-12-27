import path from "node:path";
import { expect, test } from "@playwright/test";
import type { Annotation } from "../../packages/core/src/index.js";
import { flattenTextPdf, sheet } from "./flatten-text-fixture";

const core = `/@fs/${path.resolve("packages/core/dist").replaceAll(path.sep, "/")}`;
const red = { r: 218, g: 34, b: 45, a: 255 };
const blue = { r: 18, g: 73, b: 209, a: 255 };

function ink(pageIndex: number): Annotation[] {
  const base = { pageIndex, author: null, createdAt: null };
  const solo = { x: 0.25, y: 0.35 };
  const start = { x: 0.35, y: 0.55 };
  const end = { x: 0.55, y: 0.55 };
  const last = { x: 0.675, y: 0.65 };
  return [
    {
      ...base,
      id: `solo-${pageIndex}`,
      // A single captured point has the viewer's minimum normalized bounds.
      rect: { ...solo, width: 0.005, height: 0.005 },
      color: red,
      kind: { type: "ink", strokes: [[solo]], strokeWidth: 12 },
    },
    {
      ...base,
      id: `mixed-${pageIndex}`,
      rect: { ...start, width: last.x - start.x, height: last.y - start.y },
      color: blue,
      // The short edge on the 90° sheet is not the displayed page width.
      kind: { type: "ink", strokes: [[start, end], [last]], strokeWidth: 0.0125 },
    },
  ];
}

type InkBounds = { x: number; y: number; width: number; height: number; area: number };

function checkDot(dot: InkBounds, x: number, y: number, diameter: number) {
  expect(Math.abs(dot.x - x)).toBeLessThanOrEqual(0.75);
  expect(Math.abs(dot.y - y)).toBeLessThanOrEqual(0.75);
  expect(Math.abs(dot.width - diameter)).toBeLessThanOrEqual(1);
  expect(Math.abs(dot.height - diameter)).toBeLessThanOrEqual(1);
  // Ignore antialiased edges but require a filled mark, not a small ring.
  expect(dot.area).toBeGreaterThan(0.55 * diameter ** 2);
}

function checkLine(line: InkBounds) {
  expect(Math.abs(line.x - 288)).toBeLessThanOrEqual(1);
  expect(Math.abs(line.y - 231)).toBeLessThanOrEqual(1);
  // An 8 pt round cap extends each end by 4 pt.
  expect(Math.abs(line.width - 136)).toBeLessThanOrEqual(1);
  expect(Math.abs(line.height - 8)).toBeLessThanOrEqual(1);
  expect(line.area).toBeGreaterThan(128 * 7);
}

test("one-point ink survives editable and flattened saves on cropped, rotated pages (#1424)", async ({
  page,
}) => {
  await page.goto("/");
  const report = await page.evaluate(
    async ({ core, pdf, annotations, red, blue, sheet }) => {
      const { PdfWorkerClient }: typeof import("../../packages/core/src/index.js") = await import(
        `${core}/index.js`
      );
      const { readPdfForRewrite }: typeof import("../../packages/core/src/pdf-classic-xref.js") =
        await import(`${core}/pdf-classic-xref.js`);
      const {
        attachmentDictionary,
        attachmentFields,
        attachmentValue,
      }: typeof import("../../packages/core/src/pdf-attachment-values.js") = await import(
        `${core}/pdf-attachment-values.js`
      );
      const writer = new PdfWorkerClient();
      const reader = new PdfWorkerClient();
      const wasm = new URL("/vellum-assets/wasm", location.href).href;
      const scale = 2;
      const width = sheet.width * scale;
      const height = sheet.height * scale;

      // Follow page references in the saved PDF. A rendered appearance stream
      // alone would not retain the editable ink paths.
      function savedPaths(bytes: Uint8Array) {
        const { objects } = readPdfForRewrite(bytes);
        const byId = new Map(objects.map((obj) => [obj.objectNumber, obj]));
        const counts: number[] = [];
        for (const obj of objects) {
          const page = attachmentFields(attachmentDictionary(obj));
          if (page.get("Type") !== "/Page") continue;
          const annots = attachmentValue(page.get("Annots"), byId);
          for (const [ref] of annots.matchAll(/\d+\s+\d+\s+R/g)) {
            const fields = attachmentFields(attachmentValue(ref, byId));
            if (fields.get("Subtype") !== "/Ink") continue;
            const list = attachmentValue(fields.get("InkList"), byId);
            const paths = Array.from(list.matchAll(/\[([^[\]]+)\]/g), (match) =>
              match[1].trim().split(/\s+/).map(Number),
            );
            counts.push(
              paths.filter((v) => v.length >= 2 && v.length % 2 === 0 && v.every(Number.isFinite))
                .length,
            );
          }
        }
        return counts.sort((a, b) => a - b);
      }

      function empty() {
        return { left: width, right: 0, top: height, bottom: 0, count: 0 };
      }
      function bounds(ink: ReturnType<typeof empty>): InkBounds {
        return {
          x: (ink.left + ink.right) / (2 * scale),
          y: (ink.top + ink.bottom) / (2 * scale),
          width: (ink.right - ink.left) / scale,
          height: (ink.bottom - ink.top) / scale,
          area: ink.count / scale ** 2,
        };
      }
      function measure(pixels: Uint8ClampedArray) {
        const solo = empty();
        const mixed = empty();
        const line = empty();
        const matches = (i: number, color: typeof red) =>
          Math.abs(pixels[i] - color.r) <= 26 &&
          Math.abs(pixels[i + 1] - color.g) <= 26 &&
          Math.abs(pixels[i + 2] - color.b) <= 26;
        for (let i = 0; i < pixels.length; i += 4) {
          const y = Math.floor(i / 4 / width);
          // Split the two blue strokes midway between the line and the dot.
          const ink = matches(i, red) ? solo : y < 252 * scale ? line : mixed;
          if (ink !== solo && !matches(i, blue)) continue;
          const x = (i / 4) % width;
          ink.count++;
          ink.left = Math.min(ink.left, x);
          ink.right = Math.max(ink.right, x + 1);
          ink.top = Math.min(ink.top, y);
          ink.bottom = Math.max(ink.bottom, y + 1);
        }
        return { solo: bounds(solo), mixed: bounds(mixed), line: bounds(line) };
      }

      async function inspect(bytes: Uint8Array) {
        const paths = savedPaths(bytes);
        const { pages } = await reader.open(bytes, "reopened.pdf");
        const rasters = [];
        for (const { pageIndex } of pages) {
          const pixels = await reader.render(pageIndex, width, height, 0);
          rasters.push(measure(pixels));
        }
        await reader.close();
        return { paths, rotations: pages.map((p) => p.rotation), rasters };
      }

      try {
        await writer.init(wasm);
        await reader.init(wasm);
        const input = new Uint8Array(pdf);
        const original = await inspect(input.slice());
        await writer.open(input, "dots.pdf");
        for (const annotation of annotations) await writer.addAnnotation(annotation);
        const before = await writer.exportAnnotationsJson();
        const omitted = await inspect(await writer.saveDocument({ includeAnnotations: false }));
        const editable = await inspect(await writer.saveDocument({ includeAnnotations: true }));
        const flattened = await inspect(await writer.saveDocument({ flatten: true }));
        const unchanged = (await writer.exportAnnotationsJson()) === before;
        return { original, omitted, editable, flattened, unchanged };
      } finally {
        writer.dispose();
        reader.dispose();
      }
    },
    {
      core,
      pdf: Array.from(flattenTextPdf([24, 32])),
      annotations: [...ink(0), ...ink(1)],
      red,
      blue,
      sheet,
    },
  );

  expect(report.unchanged).toBe(true);
  for (const mode of ["original", "omitted", "editable", "flattened"] as const) {
    const { paths, rotations, rasters } = report[mode];
    expect(rotations).toEqual(sheet.rotations);
    expect(paths, `${mode} ink paths`).toEqual(mode === "editable" ? [1, 1, 2, 2] : []);
    for (const [index, { solo, mixed, line }] of rasters.entries()) {
      await test.step(`${mode} at ${rotations[index]}°`, async () => {
        if (mode === "original" || mode === "omitted" || index >= 2) {
          expect(solo.area + mixed.area + line.area).toBe(0);
          return;
        }
        checkDot(solo, 160, 147, 12);
        checkDot(mixed, 432, 273, 8);
        checkLine(line);
      });
    }
  }
});
