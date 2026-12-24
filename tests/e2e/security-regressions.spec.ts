import { expect, test } from "@playwright/test";

function buildPdfWithText(text: string): Buffer {
  const escaped = text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const stream = `BT /F1 14 Tf 50 720 Td (${escaped}) Tj ET`;
  const objs = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    `5 0 obj\n<< /Length ${Buffer.byteLength(stream, "ascii")} >>\nstream\n${stream}\nendstream\nendobj\n`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (let i = 0; i < objs.length; i++) {
    offsets.push(Buffer.byteLength(pdf, "ascii"));
    pdf += objs[i];
  }
  const xrefOffset = Buffer.byteLength(pdf, "ascii");
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, "ascii");
}

test("blocks external and same-origin requests from XFDF/JSON annotation image URLs (#223)", async ({
  page,
}) => {
  const blockedUrls: string[] = [];
  page.on("request", (req) => {
    const url = req.url();
    if (url.includes("evil.example") || url.includes("same-origin-leak-check")) {
      blockedUrls.push(url);
    }
  });

  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();

  await viewer.locator("#file-picker").setInputFiles({
    name: "sec-img.pdf",
    mimeType: "application/pdf",
    buffer: buildPdfWithText("Security Test Page"),
  });
  await expect(viewer.locator("text=/ 1")).toBeVisible({ timeout: 15_000 });

  await viewer.evaluate(async (el) => {
    const host = el as unknown as {
      getEngine(): {
        addAnnotation(annot: unknown): Promise<string>;
        importXfdf(xfdf: string): Promise<number>;
      };
    };
    const engine = host.getEngine();
    await engine.importXfdf(
      `<?xml version="1.0"?><xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve"><annots>` +
        `<stamp page="0" rect="0.1,0.1,0.3,0.2" name="x-ext"><imagedata>https://evil.example/leak.png</imagedata></stamp>` +
        `<stamp page="0" rect="0.1,0.3,0.3,0.4" name="x-same" icon="APPROVED"><imagedata>/same-origin-leak-check</imagedata></stamp>` +
        `</annots></xfdf>`,
    );
    await engine.addAnnotation({
      id: "json-ext",
      pageIndex: 0,
      rect: { x: 0.4, y: 0.1, width: 0.2, height: 0.1 },
      color: { r: 0, g: 0, b: 0, a: 255 },
      author: null,
      createdAt: null,
      kind: { type: "signature", imageDataUrl: "https://evil.example/json-leak.png" },
    });
  });

  await page.waitForTimeout(300);
  expect(blockedUrls).toEqual([]);
});

test("terminates cleanly on cyclic PDF outline without hanging subsequent loads (#224)", async ({
  page,
}) => {
  // Build minimal PDF with sibling bookmark cycle (obj 6 <-> obj 7)
  const objs = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Outlines 5 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    "5 0 obj\n<< /Type /Outlines /First 6 0 R /Last 7 0 R /Count 2 >>\nendobj\n",
    "6 0 obj\n<< /Title (Loop A) /Parent 5 0 R /Next 7 0 R >>\nendobj\n",
    "7 0 obj\n<< /Title (Loop B) /Parent 5 0 R /Prev 6 0 R /Next 6 0 R >>\nendobj\n",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(pdf, "ascii"));
    pdf += obj;
  }
  const xrefOffset = Buffer.byteLength(pdf, "ascii");
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await viewer.locator("#file-picker").setInputFiles({
    name: "cyclic-outline.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(pdf, "ascii"),
  });
  await expect(viewer.locator("text=/ 1")).toBeVisible({ timeout: 10_000 });

  // Subsequent normal PDF loads immediately without hanging.
  await viewer.locator("#file-picker").setInputFiles({
    name: "after-cycle.pdf",
    mimeType: "application/pdf",
    buffer: buildPdfWithText("Recovered OK"),
  });
  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer')).toContainText(
    "Recovered OK",
    { timeout: 10_000 },
  );
});
