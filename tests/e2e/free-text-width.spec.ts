import { expect, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { mockPrinting } from "./mock-printing";
import { markerPdf } from "./page-marker-fixture";

const width = 300;
const height = 400;
const samples = [
  { text: "éééé", lines: "éééé", x: 0.2 },
  { text: "한글한글", lines: "한글\n한글", x: 0.5 },
];
const box = { y: 0.35, width: 35 / width, height: 55 / height };

test("FreeText uses the same Latin and Korean wrapping on screen, in print and flattened #4196", async ({
  page,
}) => {
  await mockPrinting(page);
  const pdf = markerPdf([
    { marker: "FREETEXT", width, height, rotation: 0, color: [255, 255, 255] },
  ]);
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await viewer.evaluate(
    async (element, { bytes, samples, box }) => {
      const host = element as VellumViewerElement;
      await host.loadDocument(
        new File([Uint8Array.from(bytes)], "widths.pdf", { type: "application/pdf" }),
      );
      const engine = host.getEngine();
      for (const [index, { text, x }] of samples.entries()) {
        await engine.addAnnotation({
          id: `sample-${index}`,
          pageIndex: 0,
          rect: { ...box, x },
          color: { r: 210, g: 0, b: 210, a: 255 },
          author: null,
          createdAt: null,
          kind: { type: "freeText", text, fontSize: 10 },
        });
      }
      await host.syncAnnotations();
      await host.updateComplete;
    },
    { bytes: Array.from(pdf), samples, box },
  );
  for (const [index, { lines }] of samples.entries()) {
    const annotation = viewer.locator(`.annot-freetext[data-annot-id="sample-${index}"]`);
    await expect.poll(async () => (await annotation.textContent())?.trim()).toBe(lines);
  }

  const pages = await page.evaluateHandle(() => {
    const snapshots: string[] = [];
    window.addEventListener(
      "test-print",
      () => {
        // Snapshot the rendered page while the print iframe and its image URL are still active.
        const frame = document.querySelector<HTMLIFrameElement>('iframe[aria-hidden="true"]');
        const image = frame?.contentDocument?.querySelector<HTMLImageElement>(".print-page img");
        if (!image?.naturalWidth) return;
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        canvas.getContext("2d")?.drawImage(image, 0, 0);
        snapshots.push(canvas.toDataURL());
      },
      { once: true },
    );
    return snapshots;
  });
  await viewer.locator('button[data-action="print"]').click();
  await expect.poll(() => pages.evaluate((snapshots) => snapshots.length)).toBe(1);
  const printed = await pages.evaluate(([snapshot]) => snapshot);
  await pages.dispose();

  const rows = await viewer.evaluate(
    async (element, { box, height, width, samples, printed }) => {
      const host = element as VellumViewerElement;
      const bytes = await host.getEngine().saveDocument({ flatten: true });
      await host.loadDocument(
        new File([new Uint8Array(bytes)], "flattened.pdf", { type: "application/pdf" }),
      );
      const flat = document.createElement("canvas");
      await host.getEngine().renderPage(0, flat, { scale: 2, devicePixelRatio: 1 });
      const printImage = new Image();
      printImage.src = printed;
      await printImage.decode();
      const print = document.createElement("canvas");
      print.width = printImage.naturalWidth;
      print.height = printImage.naturalHeight;
      print.getContext("2d")?.drawImage(printImage, 0, 0);

      const inkRows = (canvas: HTMLCanvasElement) => {
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Canvas unavailable");
        const scaleX = canvas.width / width;
        const scaleY = canvas.height / height;
        return samples.map(({ x }) => {
          // Exclude the flattened annotation's border. The second baseline is at 25.5 pt.
          const cropWidth = Math.floor((box.width * width - 8) * scaleX);
          const cropHeight = Math.floor(32 * scaleY);
          const { data } = ctx.getImageData(
            Math.round((x * width + 4) * scaleX),
            Math.round((box.y * height + 2) * scaleY),
            cropWidth,
            cropHeight,
          );
          const ink = { first: false, second: false };
          for (let i = 0; i < data.length; i += 4) {
            if (Math.min(data[i], data[i + 2]) - data[i + 1] < 55) continue;
            const relativeY = Math.floor(i / 4 / cropWidth) / scaleY + 2;
            if (relativeY < 17) ink.first = true;
            else ink.second = true;
          }
          return ink;
        });
      };
      return { printed: inkRows(print), flattened: inkRows(flat) };
    },
    { box, height, width, samples, printed },
  );
  const expected = [
    { first: true, second: false },
    { first: true, second: true },
  ];
  expect(rows.printed).toEqual(expected);
  expect(rows.flattened).toEqual(expected);
});
