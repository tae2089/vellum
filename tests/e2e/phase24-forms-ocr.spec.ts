import { expect, test } from "@playwright/test";
import { loadDemoComponents } from "./load-demo-components";

function buildSearchablePdfBuffer(token: string): Buffer {
  const stream = `BT /F1 16 Tf 3 Tr 1 0 0 1 72 700 Tm (${token}) Tj ET`;
  const objs = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >> endobj\n",
    `4 0 obj << /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
  ];
  let body = "%PDF-1.7\n";
  const offsets: number[] = [0];
  for (const obj of objs) {
    offsets.push(body.length);
    body += obj;
  }
  const xrefPos = body.length;
  body += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    body += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer << /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

test("renders Phase 24 Form Builder, XFA read-only mode, and extracts invisible 3 Tr Searchable PDF text", async ({
  page,
}, testInfo) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.goto("/");
  await loadDemoComponents(page, "vellum-form-builder");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();

  // 1. Load a Searchable PDF with invisible 3 Tr OCR text and verify real PDFium extracts it
  const searchablePdf = buildSearchablePdfBuffer("VellumOcrToken2026");
  await viewer.locator("#file-picker").setInputFiles({
    name: "searchable-ocr.pdf",
    mimeType: "application/pdf",
    buffer: searchablePdf,
  });
  await expect(viewer.locator("text=/ 1")).toBeVisible({ timeout: 15_000 });
  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer')).toContainText(
    "VellumOcrToken2026",
    { timeout: 15_000 },
  );

  // 2. Mount AcroForm Builder and XFA read-only fallback panels side-by-side
  await page.evaluate(() => {
    const overlay = document.createElement("div");
    overlay.id = "phase24-overlay";
    overlay.style.position = "fixed";
    overlay.style.right = "16px";
    overlay.style.bottom = "16px";
    overlay.style.zIndex = "9999";
    overlay.style.display = "grid";
    overlay.style.gap = "10px";
    overlay.style.width = "380px";

    const builder = document.createElement("vellum-form-builder") as HTMLElement;
    builder.id = "fb-acro";
    const changes: number[] = [];
    (window as unknown as Record<string, unknown>).__phase24Changes = changes;
    builder.addEventListener("vellum-form-builder-change", (e) => {
      changes.push((e as CustomEvent<unknown[]>).detail.length);
    });

    const xfa = document.createElement("vellum-form-builder") as HTMLElement & {
      xfaFields: unknown[];
    };
    xfa.id = "fb-xfa";
    xfa.xfaFields = [
      {
        name: "applicant",
        caption: "Applicant Name",
        value: "Kim Taebin",
        type: "text",
        readOnly: true,
      },
      {
        name: "signedDate",
        caption: "Signed Date",
        value: "2026-12-25",
        type: "date",
        readOnly: true,
      },
    ];

    overlay.append(builder, xfa);
    document.body.append(overlay);
  });

  const acro = page.locator("#fb-acro");
  await acro.locator('button[data-add-field="text"]').click();
  await acro.locator('button[data-add-field="select"]').click();
  await acro.locator('button[data-add-field="signature"]').click();
  await expect(acro.locator(".list-item")).toHaveCount(3);

  const xfa = page.locator("#fb-xfa");
  await expect(xfa.locator(".xfa-banner")).toContainText("read-only compatibility mode");
  await expect(xfa.locator('[data-xfa-field="applicant"]')).toContainText("Kim Taebin");

  if (process.env.SAVE_SCREENSHOT === "1" && testInfo.project.name === "chromium") {
    await page.screenshot({ path: "/tmp/phase24-forms-ocr.png", fullPage: false });
  }

  const changes = await page.evaluate(
    () => (window as unknown as Record<string, number[]>).__phase24Changes,
  );
  expect(changes.length).toBeGreaterThanOrEqual(3);
  expect(pageErrors).toEqual([]);
});
