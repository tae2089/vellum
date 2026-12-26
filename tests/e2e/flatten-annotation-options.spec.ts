import path from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import type { SaveDocumentOptions } from "../../packages/core/src/index.js";
import type { VellumViewerElement } from "../../packages/ui/src/vellum-viewer.js";
import { replaceDocument } from "./replace-document";

const core = path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/");
const korean = "korean-sample.pdf";
const blank = "blank-a1.pdf";

function blankA1() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1684 2384] /Resources << >> >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const start = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return start;
  });
  const xref = pdf.length;
  pdf += "xref\n0 4\n0000000000 65535 f \n";
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return { name: blank, mimeType: "application/pdf", buffer: Buffer.from(pdf) };
}

async function edit(viewer: Locator) {
  return viewer.evaluateHandle(async (element, url) => {
    const host = element as VellumViewerElement;
    const engine = host.getEngine();
    const source = host.getLastLoadedSource();
    if (!(source instanceof File)) throw new Error("Expected a local PDF");
    const { PdfWorkerClient, hasPdfByteToken }: typeof import("../../packages/core/src/index.js") =
      await import(url);
    const reader = new PdfWorkerClient();
    await reader.init(new URL("/vellum-assets/wasm", location.href).href);

    // Inspect the exported file in a separate PDF Worker, without the live annotation overlay.
    const inspect = async (bytes: Uint8Array) => {
      const square = hasPdfByteToken(bytes, "/Square");
      const { pages } = await reader.open(bytes, "copy.pdf");
      const text: string[] = [];
      for (const page of pages) text.push((await reader.getPageText(page.pageIndex)).fullText);
      const width = 600;
      const height = 850;
      const pixels = await reader.render(0, width, height, 0);
      function redInBox(x: number) {
        let red = 0;
        const start = Math.round(x * width);
        for (let row = 0.6 * height; row < 0.7 * height; row++) {
          for (let col = start; col < start + 0.2 * width; col++) {
            const offset = 4 * (row * width + col);
            if (pixels[offset] > 180 && pixels[offset + 1] < 60 && pixels[offset + 2] < 60) red++;
          }
        }
        return red;
      }
      return { text, square, left: redInBox(0.1), right: redInBox(0.6) };
    };
    const inspectOriginal = async () => inspect(new Uint8Array(await source.arrayBuffer()));
    const original = await inspectOriginal();
    const red = { r: 228, g: 24, b: 35, a: 255 };
    await engine.addAnnotation({
      id: "save-check",
      pageIndex: 0,
      rect: { x: 0.1, y: 0.6, width: 0.2, height: 0.1 },
      color: red,
      author: null,
      createdAt: null,
      kind: { type: "rectangle", strokeWidth: 3, fill: red },
    });
    await host.syncAnnotations();
    const live = async () => ({
      annotations: await engine.listAnnotations(),
      history: await engine.getHistoryState(),
      text: (await engine.getPageText(0)).fullText,
    });
    const save = async (options?: SaveDocumentOptions) => {
      const bytes = options ? await engine.saveDocument(options) : await engine.saveDocument();
      return inspect(bytes);
    };
    const move = async () => {
      const [item] = await engine.listAnnotations();
      if (!item) throw new Error("Live annotation disappeared while saving");
      const changed = await engine.updateAnnotation({ ...item, rect: { ...item.rect, x: 0.6 } });
      await host.syncAnnotations();
      return changed;
    };
    return { reader, original, inspectOriginal, live, save, move, engine };
  }, `/@fs/${core}`);
}

for (const file of [korean, blank]) {
  test(`${file}: flatten alone bakes SDK annotations, honors opt-out and preserves live edits (#1539)`, async ({
    page,
  }) => {
    await page.goto("/");
    const viewer = page.locator("vellum-viewer");
    await replaceDocument(
      viewer,
      file === korean ? path.resolve("tests/fixtures", korean) : blankA1(),
    );
    const session = await edit(viewer);
    const marker = viewer.locator('.annot-item[data-annot-id="save-check"]');
    const live = () => session.evaluate(({ live }) => live());
    const save = (options?: SaveDocumentOptions) =>
      session.evaluate(({ save }, options) => save(options), options);
    try {
      await expect(marker).toBeVisible();
      const original = await session.evaluate(({ original }) => original);
      expect(original).toMatchObject({ square: false, left: 0, right: 0 });
      if (file === korean) {
        expect(original.text).toHaveLength(2);
        expect(original.text[0]).toContain("Vellum 한글 PDF 렌더링 테스트");
      } else expect(original.text).toEqual([""]);

      const before = await live();
      expect(before.annotations).toHaveLength(1);
      expect(before.history.canUndo).toBe(true);
      const flattened = await save({ flatten: true });
      expect(flattened.text).toEqual(original.text);
      expect(flattened.square).toBe(false);
      // The 120 × 85 px opaque fill should cover the intended rectangle.
      expect(flattened.left).toBeGreaterThan(9500);
      expect(flattened.right).toBe(0);
      expect(await live()).toEqual(before);
      expect(await save({ flatten: true, includeAnnotations: true })).toEqual(flattened);
      expect(await save({ flatten: true, includeAnnotations: false })).toEqual(original);

      // Non-flattened saving still needs explicit inclusion. It writes a PDF
      // annotation dictionary instead of painting a permanent page object.
      expect(await save()).toEqual(original);
      expect(await save({ flatten: false })).toEqual(original);
      expect(await save({ includeAnnotations: false })).toEqual(original);
      const native = await save({ includeAnnotations: true });
      expect(native.square).toBe(true);
      expect(native.text).toEqual(original.text);
      expect(await save({ includeAnnotations: true, flatten: false })).toEqual(native);
      expect(await live()).toEqual(before);
      await expect(marker).toBeVisible();

      expect(await session.evaluate(({ move }) => move())).toBe(true);
      const moved = await save({ flatten: true });
      expect(moved.left).toBe(0);
      expect(moved.right).toBeGreaterThan(9500);
      expect(moved.text).toEqual(original.text);
      expect(await session.evaluate(({ engine }) => engine.undo())).toBe(true);
      expect((await live()).annotations).toEqual(before.annotations);
      expect(await session.evaluate(({ engine }) => engine.redo())).toBe(true);
      expect(await save({ flatten: true })).toEqual(moved);
      expect(await session.evaluate(({ inspectOriginal }) => inspectOriginal())).toEqual(original);
    } finally {
      await session.evaluate(({ reader }) => reader.dispose());
      await session.dispose();
    }
  });
}
