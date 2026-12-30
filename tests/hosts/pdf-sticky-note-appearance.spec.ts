import { expect, type Locator, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/vellum-viewer.js";
import { replaceDocument } from "../e2e/replace-document.js";
import { save } from "./edit-fixture.js";

function blankNotesPdf() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    ...[0, 90].map(
      (angle) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 220 220] /Rotate ${angle} >>`,
    ),
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, "0");
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${offset} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return { name: "blank-notes.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf) };
}

function canvasMarks(canvas: Locator) {
  return canvas.evaluate((node: HTMLCanvasElement) => {
    const pixels = node.getContext("2d")?.getImageData(0, 0, node.width, node.height).data ?? [];
    let opaque = 0;
    let ink = 0;
    let gold = 0;
    let rightInk = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] < 240) continue;
      opaque++;
      const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
      if (Math.min(r, g, b) >= 235) continue;
      ink++;
      if (r >= 175 && r - b > 70 && g - b > 55) gold++;
      if ((i / 4) % node.width > node.width / 2) rightInk++;
    }
    return { opaque, ink, gold, rightInk };
  });
}

test("saved PDF notes appear once in the page and keep their thumbnails after reopen #4529", async ({
  page,
}, info) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, blankNotesPdf());
  await viewer.evaluate(async (node: VellumViewerElement) => {
    const engine = node.getEngine();
    const common = {
      color: { r: 245, g: 158, b: 11, a: 255 },
      author: null,
      createdAt: null,
      rect: { x: 0.2, y: 0.24, width: 0.14, height: 0.14 },
    };
    await engine.addAnnotation({
      ...common,
      id: "sticky-parent",
      pageIndex: 0,
      kind: { type: "note", contents: "Original note" },
    });
    await engine.addAnnotation({
      ...common,
      rect: { ...common.rect, x: 0.7 },
      id: "sticky-reply",
      pageIndex: 0,
      inReplyTo: "sticky-parent",
      kind: { type: "note", contents: "A reply remains in the thread" },
    });
    await engine.addAnnotation({
      ...common,
      id: "sticky-turned",
      pageIndex: 1,
      kind: { type: "note", contents: "Note on a turned page" },
    });
    await node.syncAnnotations();
  });

  const path = await save(page, info, "saved-notes.pdf");
  await page.goto("/");
  await replaceDocument(viewer, path);
  const first = viewer.locator('.thumb-canvas[data-page="0"]');
  const turned = viewer.locator('.thumb-canvas[data-page="1"]');
  await expect(first).toBeVisible();
  await expect(turned).toBeVisible();
  await expect.poll(async () => (await canvasMarks(first)).ink).toBeGreaterThan(0);
  await expect.poll(async () => (await canvasMarks(turned)).ink).toBeGreaterThan(0);
  if (process.env.VELLUM_EVIDENCE) {
    await page.screenshot({ path: info.outputPath("saved-sticky-note.png") });
  }

  expect((await canvasMarks(first)).gold).toBeGreaterThan(8);
  expect((await canvasMarks(turned)).gold).toBeGreaterThan(8);
  expect((await canvasMarks(first)).rightInk).toBe(0);
  const firstPage = viewer.locator('.page-slot[data-page="0"]');
  await expect(firstPage.locator('.annot-item[data-annot-type="note"]')).toHaveCount(1);
  const body = firstPage.locator("canvas").first();
  await expect.poll(async () => (await canvasMarks(body)).opaque).toBeGreaterThan(0);
  expect((await canvasMarks(body)).ink).toBe(0);
  const reply = await viewer.evaluate(async (node: VellumViewerElement) =>
    (await node.getEngine().listAnnotations()).find((note) => note.id === "sticky-reply"),
  );
  expect(reply).toMatchObject({ inReplyTo: "sticky-parent" });
});
