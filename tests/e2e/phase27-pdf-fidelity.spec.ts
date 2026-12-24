import path from "node:path";
import { expect, test } from "@playwright/test";
import { optimizePdfBytes } from "../../packages/core/dist/pdf-optimizer.js";
import { signPdfBytes } from "../../packages/core/dist/pdf-signing.js";

const PDF_FIXTURE = path.resolve(process.cwd(), "tests/fixtures/korean-sample.pdf");

function makeDupStreamPdf(): Uint8Array {
  const body = "BT /F1 14 Tf 72 720 Td (Phase 27 Fidelity) Tj ET";
  const objs = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 6 0 R >>\nendobj\n",
    `5 0 obj\n<< /Length ${body.length} >>\nstream\n${body}\nendstream\nendobj\n`,
    `6 0 obj\n<< /Length ${body.length} >>\nstream\n${body}\nendstream\nendobj\n`,
    "7 0 obj\n<< /Unused (orphan) >>\nendobj\n",
  ];
  let out = "%PDF-1.4\n";
  const offs = [0];
  for (const o of objs) {
    offs.push(out.length);
    out += o;
  }
  const xref = out.length;
  out += `xref\n0 ${offs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offs.length; i++) out += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${offs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

test("Phase 27: rich flattened annotations, PAdES incremental signing, and deep optimizer", async ({
  page,
  browserName,
}) => {
  // Verify core optimizer + incremental signer
  const opt = optimizePdfBytes(makeDupStreamPdf());
  expect(opt.removedObjectCount).toBe(1);
  expect(opt.deduplicatedStreamCount).toBe(1);
  expect(opt.optimizedSize).toBeLessThan(opt.originalSize);

  const signed = await signPdfBytes(opt.bytes, {
    fieldName: "Phase27Sig",
    signerName: "Vellum QA",
    reason: "E2E Verification",
    placeholderBytes: 128,
    externalSigner: async () => new Uint8Array([0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x02]),
  });
  const signedText = new TextDecoder("latin1").decode(signed.bytes);
  expect(signedText).toContain("/Filter /Adobe.PPKLite");
  expect(signedText).toContain("/SubFilter /adbe.pkcs7.detached");

  // Load, add arrow + cloud + stamp, flatten, reload, and screenshot
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  await viewer.locator("#file-picker").setInputFiles(PDF_FIXTURE);
  await expect(viewer.locator('.page-slot[data-page="0"] canvas')).toBeVisible({ timeout: 15_000 });

  const reloadedPageCount = await viewer.evaluate(async (el) => {
    const v = el as unknown as {
      getEngine(): {
        addAnnotation(a: unknown): Promise<string>;
        saveDocument(o: unknown): Promise<Uint8Array>;
        getState(): { document: { pageCount: number } | null };
      };
      loadDocument(src: File): Promise<void>;
    };
    const eng = v.getEngine();
    await eng.addAnnotation({
      id: "p27-arrow",
      pageIndex: 0,
      rect: { x: 0.12, y: 0.18, width: 0.35, height: 0.08 },
      color: { r: 220, g: 38, b: 38, a: 255 },
      author: "QA",
      createdAt: null,
      kind: {
        type: "arrow",
        start: { x: 0.12, y: 0.22 },
        end: { x: 0.47, y: 0.22 },
        strokeWidth: 3,
      },
    });
    await eng.addAnnotation({
      id: "p27-cloud",
      pageIndex: 0,
      rect: { x: 0.12, y: 0.3, width: 0.4, height: 0.14 },
      color: { r: 37, g: 99, b: 235, a: 255 },
      author: "QA",
      createdAt: null,
      kind: { type: "cloud", strokeWidth: 2 },
    });
    await eng.addAnnotation({
      id: "p27-stamp",
      pageIndex: 0,
      rect: { x: 0.56, y: 0.16, width: 0.3, height: 0.1 },
      color: { r: 22, g: 163, b: 74, a: 255 },
      author: "QA",
      createdAt: null,
      kind: { type: "stamp", label: "APPROVED" },
    });
    const flattened = await eng.saveDocument({ includeAnnotations: true, flatten: true });
    await v.loadDocument(
      new File([flattened as Uint8Array<ArrayBuffer>], "phase27-flat.pdf", {
        type: "application/pdf",
      }),
    );
    return eng.getState().document?.pageCount ?? 0;
  });

  expect(reloadedPageCount).toBe(2);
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

  if (browserName === "chromium") {
    await page.screenshot({ path: "/tmp/phase27-pdf-fidelity.png", fullPage: false });
  }
});
