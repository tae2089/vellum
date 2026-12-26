import { expect, test } from "@playwright/test";
import { validatePdfCompliance } from "../../packages/core/src/compliance.js";
import { optimizePdfBytes } from "../../packages/core/src/pdf-optimizer.js";
import { loadDemoComponents } from "./load-demo-components";

function buildComplianceSamplePdf(options: { unusedObject?: boolean } = {}): Uint8Array {
  const unused = options.unusedObject ? `4 0 obj << /Unused (${"z".repeat(240)}) >> endobj\n` : "";
  const stream = "BT /F1 16 Tf 1 0 0 1 72 700 Tm (Vellum Phase 25 Sample) Tj ET";
  const objs = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R /Lang (ko-KR) /MarkInfo << /Marked true >> /StructTreeRoot 5 0 R /OutputIntents [ << /S /GTS_PDFA1 >> ] >> endobj\n",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 6 0 R >> >> /Contents 7 0 R >> endobj\n",
    unused,
    "5 0 obj << /Type /StructTreeRoot /K [ << /S /Figure /Alt (Logo) >> ] >> endobj\n",
    "6 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica /FontDescriptor 9 0 R >> endobj\n",
    `7 0 obj << /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
    "8 0 obj << /Type /Metadata /Subtype /XML >> stream\n<x:xmpmeta><pdfaid:part>2</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance></x:xmpmeta>\nendstream endobj\n",
    "9 0 obj << /Type /FontDescriptor /FontName /Helvetica /FontFile2 10 0 R >> endobj\n",
    "10 0 obj << /Length 4 >>\nstream\nfont\nendstream\nendobj\n",
  ].filter(Boolean);

  let body = "%PDF-1.7\n";
  for (const obj of objs) {
    body += obj;
  }
  body += "trailer << /Size 11 /Root 1 0 R >>\n%%EOF\n";
  return new TextEncoder().encode(body);
}

test("renders Phase 25 Content Edit overlay, validates PDF/A & PDF/UA, and optimizes PDF bytes", async ({
  page,
}, testInfo) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  const rawPdf = buildComplianceSamplePdf({ unusedObject: true });
  const compliance = validatePdfCompliance(rawPdf);
  expect(compliance.isPdfaCompliant).toBe(true);
  expect(compliance.isPdfuaCompliant).toBe(true);

  const optimized = optimizePdfBytes(rawPdf, { removeUnusedObjects: true, linearize: true });
  expect(optimized.removedObjectCount).toBeGreaterThanOrEqual(1);
  expect(optimized.optimizedSize).toBeLessThan(optimized.originalSize);
  expect(optimized.linearized).toBe(true);

  await page.goto("/");
  await loadDemoComponents(page, "vellum-content-edit-overlay");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();

  await viewer.locator("#file-picker").setInputFiles({
    name: "phase25-optimized.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(optimized.bytes),
  });
  await expect(viewer.locator("text=/ 1")).toBeVisible({ timeout: 15_000 });

  await page.evaluate(
    ({ comp, opt }) => {
      const panel = document.createElement("div");
      panel.id = "phase25-panel";
      panel.style.position = "fixed";
      panel.style.right = "16px";
      panel.style.bottom = "16px";
      panel.style.zIndex = "9999";
      panel.style.width = "390px";
      panel.style.padding = "12px";
      panel.style.borderRadius = "10px";
      panel.style.background = "#ffffff";
      panel.style.border = "1px solid #cbd5e1";
      panel.style.boxShadow = "0 10px 28px rgba(15, 23, 42, 0.16)";
      panel.style.fontFamily = "system-ui, -apple-system, sans-serif";
      panel.style.fontSize = "12px";
      panel.style.color = "#0f172a";
      panel.style.display = "grid";
      panel.style.gap = "10px";

      const badgeRow = document.createElement("div");
      badgeRow.style.display = "flex";
      badgeRow.style.gap = "6px";
      badgeRow.style.flexWrap = "wrap";
      badgeRow.innerHTML = [
        `<span style="padding:3px 8px;border-radius:999px;background:#dcfce7;color:#166534;font-weight:600;">PDF/A-${comp.pdfaPart ?? "?"}${comp.pdfaConformance ?? ""} OK</span>`,
        `<span style="padding:3px 8px;border-radius:999px;background:#dbeafe;color:#1e40af;font-weight:600;">PDF/UA OK</span>`,
        `<span style="padding:3px 8px;border-radius:999px;background:#f3e8ff;color:#6b21a8;font-weight:600;">Optimized ${opt.originalSize}B → ${opt.optimizedSize}B (-${opt.removedObjectCount} obj)</span>`,
      ].join("");

      const overlay = document.createElement("vellum-content-edit-overlay") as HTMLElement & {
        textObjects: unknown[];
        imageObjects: unknown[];
      };
      overlay.id = "ce-overlay";
      overlay.textObjects = [
        {
          pageIndex: 0,
          objectIndex: 0,
          text: "Original Heading",
          fontSize: 16,
          rect: { left: 0.08, top: 0.14, width: 0.56, height: 0.18 },
        },
      ];
      overlay.imageObjects = [
        {
          pageIndex: 0,
          objectIndex: 1,
          pixelWidth: 320,
          pixelHeight: 180,
          rect: { left: 0.14, top: 0.44, width: 0.42, height: 0.34 },
        },
      ];

      panel.append(badgeRow, overlay);
      document.body.append(panel);
    },
    {
      comp: {
        pdfaPart: compliance.pdfaPart,
        pdfaConformance: compliance.pdfaConformance,
      },
      opt: {
        originalSize: optimized.originalSize,
        optimizedSize: optimized.optimizedSize,
        removedObjectCount: optimized.removedObjectCount,
      },
    },
  );

  const ce = page.locator("#ce-overlay");
  await ce.locator('[data-text-obj="0"]').click();
  await ce.locator('[data-editor="text"] input').fill("Updated Heading");
  await ce.locator('button[data-action="apply-text"]').click();
  await expect(ce.locator('button[data-action="edit-undo"]')).toBeEnabled();

  await ce.locator('button[data-action="edit-undo"]').click();
  await expect(ce.locator('[data-editor="text"] input')).toHaveValue("Original Heading");
  await ce.locator('button[data-action="edit-redo"]').click();
  await expect(ce.locator('[data-editor="text"] input')).toHaveValue("Updated Heading");

  await expect(page.locator("#phase25-panel")).toContainText("PDF/A-2B OK");
  await expect(page.locator("#phase25-panel")).toContainText("PDF/UA OK");

  if (process.env.SAVE_SCREENSHOT === "1" && testInfo.project.name === "chromium") {
    await page.screenshot({ path: "/tmp/phase25-content-edit.png", fullPage: false });
  }

  expect(pageErrors).toEqual([]);
});
