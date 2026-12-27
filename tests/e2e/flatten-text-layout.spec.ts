import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { box, flattenTextPdf, labels, sheet } from "./flatten-text-fixture";
import { replaceDocument } from "./replace-document";

const fixture = `/@fs/${path.resolve("tests/e2e/flatten-text-fixture.ts").replaceAll(path.sep, "/")}`;
test.use({ viewport: { width: 1640, height: 1080 }, deviceScaleFactor: 1 });

async function checkPages(viewer: Locator) {
  await expect(viewer.locator(".toolbar").getByText("100%", { exact: true })).toBeVisible();
  const pages = await viewer.evaluate((el) => {
    const state = (el as VellumViewerElement).getEngine().getState();
    return state.document?.pages.map(({ width, height, rotation }) => ({
      width,
      height,
      rotation,
    }));
  });
  expect(pages).toEqual(
    sheet.rotations.map((rotation) => ({ width: sheet.width, height: sheet.height, rotation })),
  );
}

async function openSheet(page: Page) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: "layout.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(flattenTextPdf()),
  });
  await viewer.getByRole("combobox", { name: "View mode" }).selectOption("single");
  await checkPages(viewer);
  return viewer;
}

async function openLayout(page: Page) {
  const viewer = await openSheet(page);
  await viewer.evaluate(async (el, url) => {
    const { addLayoutText }: typeof import("./flatten-text-fixture") = await import(url);
    await addLayoutText(el as VellumViewerElement);
  }, fixture);
  return viewer;
}

async function flattenAndReopen(page: Page, viewer: Locator) {
  const saved = page.waitForEvent("download");
  await viewer.locator('button[data-action="flatten-pdf"]').click();
  const file = await saved;
  await replaceDocument(viewer, {
    name: "layout-copy.pdf",
    mimeType: "application/pdf",
    buffer: await readFile(await file.path()),
  });
  await viewer.getByRole("combobox", { name: "View mode" }).selectOption("single");
  await checkPages(viewer);
  const count = await viewer.evaluate(async (el) => {
    const engine = (el as VellumViewerElement).getEngine();
    return (await engine.listAnnotations()).length;
  });
  expect(count).toBe(0);
}

type Line = { left: number; top: number; width: number; height: number };

// Scan the real composite screenshot, including the editable DOM overlay before
// flattening and only PDFium's rendered page afterwards. Ignore the border.
async function measurePage(viewer: Locator, index: number, editable: boolean, turned = false) {
  await viewer.evaluate((el, n) => (el as VellumViewerElement).goToPage(n), index + 1);
  const slot = viewer.locator(`.page-slot[data-page="${index}"]`);
  // Isolate this sheet from smooth scrolling while capturing pixel bounds.
  await expect(slot).toBeInViewport({ ratio: 1 });
  await expect(slot.locator(".annot-freetext")).toHaveCount(editable ? labels.length : 0);
  await expect(slot.locator(".text-layer")).toContainText(/Text\s*layout/);
  await expect(slot.locator(".text-layer")).toHaveAttribute("data-rotation", turned ? "90" : "0");
  const canvas = slot.locator("canvas");
  await expect(canvas).toHaveJSProperty("width", turned ? sheet.height : sheet.width);
  await expect(canvas).toHaveJSProperty("height", turned ? sheet.width : sheet.height);
  // The dark heading distinguishes a rendered sheet from an empty page canvas.
  await expect
    .poll(() =>
      canvas.evaluate((el: HTMLCanvasElement, turned) => {
        const pixel = el.getContext("2d")?.getImageData(turned ? el.width - 12 : 12, 12, 1, 1).data;
        return pixel && pixel[3] > 240 && pixel[0] < 80;
      }, turned),
    )
    .toBe(true);
  const png = await slot.screenshot({ scale: "css", animations: "disabled" });
  return viewer.evaluate(
    async (_, { png, labels, box, turned, sheet }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = sheet.width;
      canvas.height = sheet.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Unable to inspect layout");
      // Undo the viewer's quarter turn on the screenshot, independently of
      // the overlay. A cropped or stationary label cannot regain its pixels.
      if (turned) ctx.setTransform(0, -1, 1, 0, 0, sheet.height);
      ctx.drawImage(image, 0, 0);

      function rowBounds(data: Uint8ClampedArray, y: number) {
        let left = box.width;
        let right = -1;
        for (let x = 3; x < box.width - 3; x++) {
          const i = (y * box.width + x) * 4;
          // Red English and teal Korean ink stand out against grayscale artwork.
          if (Math.abs(data[i] - data[i + 2]) < 42) continue;
          left = Math.min(left, x);
          right = Math.max(right, x);
        }
        return { left, right };
      }

      function findLines(data: Uint8ClampedArray) {
        const lines: Line[] = [];
        for (let y = 3; y < box.height - 3; y++) {
          const { left, right } = rowBounds(data, y);
          if (right < left) continue;
          const last = lines.at(-1);
          // A small gap can separate strokes within one Korean syllable.
          if (!last || y - (last.top + last.height) >= 4) {
            lines.push({ left, top: y, width: right - left + 1, height: 1 });
          } else {
            const end = Math.max(last.left + last.width, right + 1);
            last.left = Math.min(last.left, left);
            last.width = end - last.left;
            last.height = y - last.top + 1;
          }
        }
        return lines;
      }

      return labels.map(({ x, y }) =>
        findLines(ctx.getImageData(x, y, box.width, box.height).data),
      );
    },
    { png: png.toString("base64"), labels, box, turned, sheet },
  );
}

function near(actual: number, expected: number, tolerance: number, field: string) {
  expect(Math.abs(actual - expected), `${field}: ${actual} vs ${expected}`).toBeLessThanOrEqual(
    tolerance,
  );
}

function compareLines(before: Line[], after: Line[], index: number) {
  const label = labels[index];
  const manual = label.text.includes("\n");
  if (manual) {
    expect(before).toHaveLength(3);
    // Two leading spaces only on the middle line must survive the copy.
    expect(before[1].left - before[0].left).toBeGreaterThan(5);
    expect(before[1].width).toBeGreaterThan(before[0].width);
  } else {
    expect(before.length).toBeGreaterThan(1);
  }
  expect(after).toHaveLength(before.length);
  near(before[0].left, 5, 3, "left inset");
  near(before[0].top, 8, 6, "first row");
  for (const [i, reference] of before.entries()) {
    const measured = after[i];
    if (i > 0) {
      near(reference.top - before[i - 1].top, box.fontSize * 1.25, 4, "line spacing");
    }
    // Each line is left-anchored. Unequal widths in reading order distinguish
    // upright text from a 180° reversal, even with identical box bounds.
    near(measured.left, reference.left, 3, `line ${i + 1} left`);
    near(measured.top, reference.top, 4, `line ${i + 1} top`);
    near(measured.height, reference.height, 4, `line ${i + 1} height`);
    near(
      measured.width,
      reference.width,
      Math.max(5, reference.width * 0.05),
      `line ${i + 1} width`,
    );
  }
}

async function checkSearch(viewer: Locator) {
  const hits = await viewer.evaluate(async (el) => {
    const engine = (el as VellumViewerElement).getEngine();
    const results = [];
    for (const word of ["LUMEN", "AUTUMN", "PARK", "WILLOW", "RIDGE"]) {
      const { matches } = await engine.search(word, { caseSensitive: true });
      results.push(matches.map(({ pageIndex }) => pageIndex));
    }
    return results;
  });
  for (const pages of hits) expect(pages).toEqual([0, 1, 2, 3]);
}

test("flattened FreeText preserves English and Korean layout on intrinsically rotated pages (#1423)", async ({
  page,
}) => {
  const viewer = await openLayout(page);
  const original: Line[][][] = [];
  for (const index of sheet.rotations.keys()) {
    original.push(await measurePage(viewer, index, true));
  }
  await flattenAndReopen(page, viewer);
  for (const [index, angle] of sheet.rotations.entries()) {
    const copy = await measurePage(viewer, index, false);
    for (const [n, label] of labels.entries()) {
      await test.step(`${angle}° · ${label.caption}`, async () => {
        compareLines(original[index][n], copy[n], n);
      });
    }
  }
  await checkSearch(viewer);
});

test("a viewer quarter turn rotates every FreeText line without clipping (#1423)", async ({
  page,
}) => {
  const viewer = await openLayout(page);
  const upright = await measurePage(viewer, 0, true);
  await viewer.getByRole("button", { name: "Rotate", exact: true }).click();
  const turned = await measurePage(viewer, 0, true, true);
  for (const [i, label] of labels.entries()) {
    await test.step(label.caption, async () => compareLines(upright[i], turned[i], i));
  }
});

test("a short ASCII line stays searchable in an 18 pt box with or without trailing blank lines (#1423)", async ({
  page,
}) => {
  const viewer = await openSheet(page);
  await viewer.evaluate(async (el) => {
    const host = el as VellumViewerElement;
    for (const [pageIndex, text] of ["TEST", "TEST\n", "TEST\n\n"].entries()) {
      await host.getEngine().addAnnotation({
        id: `short-${pageIndex}`,
        pageIndex,
        rect: { x: 0.1, y: 0.3, width: 72 / 640, height: 18 / 420 },
        color: { r: 195, g: 49, b: 21, a: 255 },
        author: null,
        createdAt: null,
        kind: { type: "freeText", text, fontSize: 14 },
      });
    }
    await host.syncAnnotations();
  });
  await flattenAndReopen(page, viewer);
  const pages = await viewer.evaluate(async (el) => {
    const { matches } = await (el as VellumViewerElement).getEngine().search("TEST", {
      caseSensitive: true,
    });
    return matches.map((match) => match.pageIndex);
  });
  expect(pages).toEqual([0, 1, 2]);
});
