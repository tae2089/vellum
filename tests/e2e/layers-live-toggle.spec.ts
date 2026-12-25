import { expect, test } from "@playwright/test";

function buildTwoLayerPdfBytes(): number[] {
  const pageStream =
    "/OC /L1 BDC 0.88 0.16 0.16 rg 40 480 220 210 re f EMC\n" +
    "/OC /L2 BDC 0.12 0.36 0.90 rg 320 480 220 210 re f EMC\n";
  const objs = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [4 0 R 5 0 R] /D << /BaseState /ON /OFF [] /Order [4 0 R 5 0 R] >> >> >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Properties << /L1 4 0 R /L2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /OCG /Name (Red Layer) >>\nendobj\n",
    "5 0 obj\n<< /Type /OCG /Name (Blue Layer) >>\nendobj\n",
    `6 0 obj\n<< /Length ${pageStream.length} >>\nstream\n${pageStream}endstream\nendobj\n`,
  ];
  let out = "%PDF-1.7\n";
  const offs = [0];
  for (const o of objs) {
    offs.push(out.length);
    out += o;
  }
  const xref = out.length;
  out += `xref\n0 ${offs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offs.length; i++) out += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${offs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Array.from(out, (ch) => ch.charCodeAt(0) & 0xff);
}

test("toggling OCG layer updates canvas pixels, thumbnail, and preserves annotations (#508)", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForFunction(() => Boolean(customElements.get("vellum-viewer")));
  const viewer = page.locator("vellum-viewer");

  const bytes = buildTwoLayerPdfBytes();
  await viewer.evaluate(async (el, pdfBytes) => {
    const file = new File([new Uint8Array(pdfBytes)], "layers.pdf", { type: "application/pdf" });
    await (el as unknown as { loadDocument: (f: File) => Promise<void> }).loadDocument(file);
  }, bytes);
  await page.waitForTimeout(800);

  await viewer.evaluate(async (el) => {
    const host = el as unknown as {
      getEngine: () => { addAnnotation: (a: unknown) => Promise<string> };
    };
    await host.getEngine().addAnnotation({
      id: "layer-keep-annot",
      pageIndex: 0,
      rect: { x: 0.56, y: 0.44, width: 0.25, height: 0.08 },
      color: { r: 250, g: 204, b: 21, a: 255 },
      author: "e2e",
      createdAt: null,
      kind: { type: "redact", overlayText: null, applied: false },
    });
  });

  const sample = () =>
    viewer.evaluate((el) => {
      const c = el.shadowRoot?.querySelector<HTMLCanvasElement>(".viewport canvas");
      const thumb = el.shadowRoot?.querySelector<HTMLCanvasElement>(".thumb-canvas");
      if (!c || !thumb) return null;
      const ctx = c.getContext("2d");
      const tctx = thumb.getContext("2d");
      if (!ctx || !tctx) return null;
      const px = (nx: number, ny: number) =>
        Array.from(
          ctx.getImageData(Math.floor(c.width * nx), Math.floor(c.height * ny), 1, 1).data,
        ).slice(0, 3);
      const tpx = (nx: number, ny: number) =>
        Array.from(
          tctx.getImageData(Math.floor(thumb.width * nx), Math.floor(thumb.height * ny), 1, 1).data,
        ).slice(0, 3);
      return { red: px(0.25, 0.27), blue: px(0.71, 0.27), thumbRed: tpx(0.25, 0.27) };
    });

  const before = await sample();
  expect(before).not.toBeNull();
  expect(before?.red[0]).toBeGreaterThan(180);
  expect(before?.red[1]).toBeLessThan(80);
  expect(before?.blue[2]).toBeGreaterThan(180);

  await viewer.locator('button:has-text("Tools")').first().click();
  await viewer.locator('button:has-text("Layers")').first().click();
  await viewer.locator('label:has-text("Red Layer") input[type="checkbox"]').first().uncheck();
  await page.waitForTimeout(900);

  const after = await sample();
  expect(after).not.toBeNull();
  expect(after?.red[0]).toBeGreaterThan(240);
  expect(after?.red[1]).toBeGreaterThan(240);
  expect(after?.red[2]).toBeGreaterThan(240);
  expect(after?.blue[2]).toBeGreaterThan(180);
  expect(after?.thumbRed[0]).toBeGreaterThan(240);
  expect(after?.thumbRed[1]).toBeGreaterThan(240);

  const annotCount = await viewer.evaluate(async (el) => {
    const host = el as unknown as {
      getEngine: () => { listAnnotations: () => Promise<unknown[]> };
    };
    return (await host.getEngine().listAnnotations()).length;
  });
  expect(annotCount).toBe(1);
});
