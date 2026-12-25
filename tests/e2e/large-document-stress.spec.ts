import { expect, test } from "@playwright/test";

function buildMinimalPdf(pageCount: number): Buffer {
  const objects: string[] = [];
  const addObj = (body: string): number => {
    objects.push(body);
    return objects.length;
  };

  const catalogId = addObj("");
  const pagesId = addObj("");
  const fontId = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const pageIds: number[] = [];

  for (let i = 1; i <= pageCount; i++) {
    const stream = `BT /F1 18 Tf 56 720 Td (Vellum Stress Page ${i}) Tj ET`;
    const contentId = addObj(
      `<< /Length ${Buffer.byteLength(stream, "ascii")} >>\nstream\n${stream}\nendstream`,
    );
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] =
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageCount} >>`;

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(pdf, "ascii"));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }

  const xrefOffset = Buffer.byteLength(pdf, "ascii");
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, "ascii");
}

test("handles 120-page PDF while enforcing LRU canvas cache cap (<= 14)", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  const pdfBuffer = buildMinimalPdf(120);
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();

  await viewer.locator("#file-picker").setInputFiles({
    name: "stress-120p.pdf",
    mimeType: "application/pdf",
    buffer: pdfBuffer,
  });

  await expect(viewer.locator("text=/ 120")).toBeVisible({ timeout: 20_000 });
  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer')).toContainText(
    "Vellum Stress Page 1",
    { timeout: 15_000 },
  );

  // Offscreen slots reserve layout space without allocating a default 300 × 150 bitmap.
  const placeholder = viewer.locator(".page-slot canvas").last();
  await expect(placeholder).toHaveJSProperty("width", 0);
  await expect(placeholder).toHaveJSProperty("height", 0);

  for (const targetPage of [35, 70, 105, 120]) {
    await viewer.evaluate((el, p) => {
      const host = el as unknown as { goToPage(pageNumber: number): void };
      host.goToPage(p);
    }, targetPage);
    await expect
      .poll(
        async () =>
          viewer.evaluate((el, idx) => {
            const slot = el.shadowRoot?.querySelector(
              `.page-slot[data-page="${idx}"] canvas`,
            ) as HTMLCanvasElement | null;
            return Boolean(slot && slot.width > 0 && slot.height > 0);
          }, targetPage - 1),
        { timeout: 15_000 },
      )
      .toBe(true);
  }

  const activeCanvasCount = await viewer.evaluate((el) => {
    const canvases = el.shadowRoot?.querySelectorAll(".page-slot canvas") ?? [];
    let count = 0;
    for (const c of canvases) {
      const canvas = c as HTMLCanvasElement;
      if (canvas.width > 0 && canvas.height > 0) count++;
    }
    return count;
  });
  expect(activeCanvasCount).toBeGreaterThan(0);
  expect(activeCanvasCount).toBeLessThanOrEqual(14);

  await expect(viewer.locator('.page-slot[data-page="119"] .text-layer')).toContainText(
    "Vellum Stress Page 120",
    { timeout: 15_000 },
  );

  const matchCount = await viewer.evaluate(async (el) => {
    const host = el as unknown as {
      getEngine(): { search(query: string): Promise<{ matches: unknown[] }> };
    };
    return (await host.getEngine().search("Page 120")).matches.length;
  });
  expect(matchCount).toBeGreaterThanOrEqual(1);
  expect(pageErrors).toEqual([]);
});
