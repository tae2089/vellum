import path from "node:path";
import { expect, test } from "@playwright/test";

const PDF_FIXTURE = path.resolve(process.cwd(), "tests/fixtures/korean-sample.pdf");
const DOCX_FIXTURE = path.resolve(process.cwd(), "tests/fixtures/rich-korean-sample.docx");

test("Phase 30: lazy adapters and Worker-offloaded compliance, optimize, and PDF/A-2b", async ({
  page,
  browserName,
}) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();

  // 1. Real PDF -> Worker-offloaded validateCompliance, optimizeDocument, convertToPdfA2b
  await viewer.locator("#file-picker").setInputFiles(PDF_FIXTURE);
  await expect(viewer.locator('.page-slot[data-page="0"] canvas')).toBeVisible({ timeout: 15_000 });

  const workerResults = await viewer.evaluate(async (el) => {
    const eng = (
      el as unknown as {
        getEngine(): {
          validateCompliance(): Promise<{ isPdfaCompliant: boolean }>;
          optimizeDocument(): Promise<{
            originalSize: number;
            optimizedSize: number;
            bytes: Uint8Array;
          }>;
          convertToPdfA2b(o: unknown): Promise<{
            part: string;
            conformance: string;
            language: string;
            report: {
              isPdfaCompliant: boolean;
              isPdfuaCompliant: boolean;
              hasXmpMetadata: boolean;
              hasOutputIntents: boolean;
              isMarked: boolean;
              hasDocumentLang: boolean;
              hasStructTreeRoot: boolean;
              issues: Array<{ code: string }>;
            };
          }>;
        };
      }
    ).getEngine();
    const initial = await eng.validateCompliance();
    const opt = await eng.optimizeDocument();
    const pdfa = await eng.convertToPdfA2b({ language: "ko-KR", ensureStructTree: true });
    return {
      initialPdfa: initial.isPdfaCompliant,
      optOriginalSize: opt.originalSize,
      optSize: opt.optimizedSize,
      pdfaPart: pdfa.part,
      pdfaConformance: pdfa.conformance,
      pdfaLang: pdfa.language,
      hasXmp: pdfa.report.hasXmpMetadata,
      hasOutputIntents: pdfa.report.hasOutputIntents,
      isMarked: pdfa.report.isMarked,
      hasLang: pdfa.report.hasDocumentLang,
      hasStructTree: pdfa.report.hasStructTreeRoot,
      pdfuaOk: pdfa.report.isPdfuaCompliant,
      issueCodes: pdfa.report.issues.map((i) => i.code),
    };
  });

  expect(workerResults.optOriginalSize).toBeGreaterThan(0);
  expect(workerResults.optSize).toBeGreaterThan(0);
  expect(workerResults.pdfaPart).toBe("2");
  expect(workerResults.pdfaConformance).toBe("B");
  expect(workerResults.pdfaLang).toBe("ko-KR");
  expect(workerResults.hasXmp).toBe(true);
  expect(workerResults.hasOutputIntents).toBe(true);
  expect(workerResults.isMarked).toBe(true);
  expect(workerResults.hasLang).toBe(true);
  expect(workerResults.hasStructTree).toBe(true);
  expect(workerResults.pdfuaOk).toBe(true);
  // Real korean-sample.pdf has unembedded fonts; verify no other PDF/A structural error remains
  expect(workerResults.issueCodes.every((c) => c === "PDFA_UNEMBEDDED_FONT")).toBe(true);

  if (browserName === "chromium") {
    await page.waitForTimeout(200);
    await page.screenshot({ path: "/tmp/phase30-performance.png" });
  }

  // 2. Lazy DOCX adapter loads dynamically on demand and renders cleanly
  await viewer.locator("#file-picker").setInputFiles(DOCX_FIXTURE);
  await expect(viewer.locator('.page-slot[data-page="0"] canvas')).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(() =>
      viewer.evaluate((el) => {
        const c = el.shadowRoot?.querySelector<HTMLCanvasElement>(
          '.page-slot[data-page="0"] canvas',
        );
        return Boolean(c && c.width > 0 && c.height > 0);
      }),
    )
    .toBe(true);
});
