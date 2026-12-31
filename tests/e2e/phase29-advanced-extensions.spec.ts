import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  evaluateFormCalculations,
  executeAcroFormScript,
} from "../../packages/core/dist/acroform-js.js";
import {
  applyDicomWindowLevel,
  parseDicomPart10,
  readDicomHounsfieldUnit,
} from "../../packages/core/dist/adapters/dicom-adapter.js";
import {
  extractDxfLayers,
  filterDxfByLayers,
  parseDxfEntities,
} from "../../packages/core/dist/adapters/dxf-adapter.js";
import { validatePdfCompliance } from "../../packages/core/dist/compliance.js";
import { convertToPdfA2b } from "../../packages/core/dist/pdfa-converter.js";

function makeMinimalPdf(): Uint8Array {
  const objs = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /OpenAction << /S /JavaScript /JS (app.alert(1)) >> >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n",
    "4 0 obj\n<< /Length 42 >>\nstream\nBT /F1 12 Tf 72 720 Td (Phase 29 E2E) Tj ET\nendstream\nendobj\n",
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

function makeDicomSample(): Uint8Array {
  const chunks: Uint8Array[] = [];
  const pre = new Uint8Array(132);
  pre.set([0x44, 0x49, 0x43, 0x4d], 128);
  chunks.push(pre);
  const tag = (g: number, e: number, vr: string, val: Uint8Array) => {
    const isLong = vr === "OW";
    const h = new Uint8Array(isLong ? 12 : 8);
    const v = new DataView(h.buffer);
    v.setUint16(0, g, true);
    v.setUint16(2, e, true);
    h[4] = vr.charCodeAt(0);
    h[5] = vr.charCodeAt(1);
    if (isLong) v.setUint32(8, val.length, true);
    else v.setUint16(6, val.length, true);
    chunks.push(h, val);
  };
  const u16 = (n: number) => {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, n, true);
    return b;
  };
  const ds = (s: string) => new TextEncoder().encode(s.length % 2 ? `${s} ` : s);
  tag(0x0028, 0x0010, "US", u16(1));
  tag(0x0028, 0x0011, "US", u16(2));
  tag(0x0028, 0x0100, "US", u16(16));
  tag(0x0028, 0x1050, "DS", ds("40"));
  tag(0x0028, 0x1051, "DS", ds("400"));
  tag(0x0028, 0x1052, "DS", ds("-1024"));
  tag(0x0028, 0x1053, "DS", ds("1"));
  const px = new Uint8Array(4);
  new DataView(px.buffer).setUint16(0, 1024, true); // 0 HU
  new DataView(px.buffer).setUint16(2, 1064, true); // 40 HU
  tag(0x7fe0, 0x0010, "OW", px);
  const out = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0));
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

const uiUrl = `/@fs/${path.resolve("packages/ui/dist/index.js").replaceAll(path.sep, "/")}`;

test("Phase 29: PDF/A-2b, safe AcroForm JS, rich DOCX editor, and DICOM/DXF adapters", async ({
  page,
  browserName,
}) => {
  // 1. PDF/A-2b conversion + sanitization
  const pdfa = convertToPdfA2b(makeMinimalPdf(), {
    language: "ko-KR",
    title: "Phase 29 Archive",
    ensureStructTree: true,
  });
  expect(pdfa.strippedActionsCount).toBeGreaterThanOrEqual(1);
  const pdfaText = new TextDecoder("latin1").decode(pdfa.bytes);
  expect(pdfaText).not.toContain("/JavaScript");
  const report = validatePdfCompliance(pdfa.bytes);
  expect(report.isPdfaCompliant).toBe(true);
  expect(report.isPdfuaCompliant).toBe(true);
  expect(report.pdfaPart).toBe("2");
  expect(report.pdfaConformance).toBe("B");

  // 2. Zero-eval AcroForm JS calculation + formatting + injection blocking
  const form = evaluateFormCalculations(
    [
      {
        name: "total",
        calculate: 'AFSimple_Calculate("SUM", "a", "b")',
        format: 'AFNumber_Format(2, 0, 0, 0, "$", true)',
      },
      { name: "ratio", format: "AFPercent_Format(1, 0)" },
    ],
    { a: 120, b: 80, ratio: 0.25 },
  );
  expect(form.values.total).toBe(200);
  expect(form.formatted.total).toBe("$200.00");
  expect(form.formatted.ratio).toBe("25.0%");
  expect(() => executeAcroFormScript("constructor.constructor('return 1')()", {})).toThrow();

  // 3. DICOM 16-bit Window/Level & HU readout + DXF LWPOLYLINE / layer filter
  const dcm = parseDicomPart10(makeDicomSample());
  expect(readDicomHounsfieldUnit(dcm, 0, 0)).toBe(0);
  expect(readDicomHounsfieldUnit(dcm, 1, 0)).toBe(40);
  expect(applyDicomWindowLevel(dcm, 40, 400)[4]).toBe(128);

  const dxf = [
    "0",
    "LWPOLYLINE",
    "8",
    "Structure",
    "70",
    "1",
    "10",
    "0",
    "20",
    "0",
    "10",
    "10",
    "20",
    "0",
    "0",
    "TEXT",
    "8",
    "Notes",
    "10",
    "2",
    "20",
    "2",
    "40",
    "8",
    "1",
    "P29",
  ].join("\n");
  const entities = parseDxfEntities(dxf);
  expect(extractDxfLayers(entities)).toEqual(["Notes", "Structure"]);
  expect(filterDxfByLayers(entities, new Set(["Structure"]))).toHaveLength(1);

  // 4. Rich DOCX editor overlay interaction in browser
  await page.goto("/");
  await expect(page.locator("vellum-viewer")).toBeVisible();

  // The demo loads only the viewer entry; this overlay ships in the full UI entry.
  await page.evaluate((url) => import(url), uiUrl);
  await page.evaluate(() => {
    const wrap = document.createElement("div");
    wrap.id = "p29-docx-wrap";
    wrap.style.cssText =
      "position:fixed;inset:52px 160px auto;z-index:9999;box-shadow:0 20px 60px rgba(15,23,42,.26);border-radius:12px;";
    const el = document.createElement("vellum-docx-editor-overlay") as HTMLElement & {
      locale: string;
      paragraphs: Array<{
        index: number;
        text: string;
        bold?: boolean;
        italic?: boolean;
        underline?: boolean;
        align?: string;
      }>;
    };
    el.id = "p29-docx-editor";
    el.locale = "ko";
    el.paragraphs = [
      { index: 0, text: "Phase 29 고급 확장 검증 문서", bold: true, align: "center" },
      { index: 1, text: "PDF/A-2b · AcroForm JS · DOCX 리치 편집 · DICOM/DXF" },
    ];
    wrap.appendChild(el);
    document.body.appendChild(wrap);
  });

  const editor = page.locator("#p29-docx-editor");
  await editor.locator('[data-toggle-underline="1"]').click();
  await editor.locator('[data-align="right"][data-align-index="1"]').click();
  await editor.locator('[data-action="docx-add-paragraph"]').click();
  await expect(editor.locator("[data-paragraph-index]")).toHaveCount(3);

  if (browserName === "chromium") {
    await page.waitForTimeout(200);
    await page.screenshot({ path: "/tmp/phase29-advanced-extensions.png" });
  }

  await editor.locator('[data-action="docx-undo"]').click();
  await expect(editor.locator("[data-paragraph-index]")).toHaveCount(2);
  await editor.locator('[data-action="docx-redo"]').click();
  await expect(editor.locator("[data-paragraph-index]")).toHaveCount(3);
  await editor.locator('[data-delete-paragraph="2"]').click();
  await expect(editor.locator("[data-paragraph-index]")).toHaveCount(2);

  const saved = await editor.evaluate(
    (el) =>
      new Promise<unknown[]>((resolve) => {
        el.addEventListener("vellum-docx-save", (ev) => resolve((ev as CustomEvent).detail), {
          once: true,
        });
        el.shadowRoot?.querySelector<HTMLButtonElement>('[data-action="docx-save"]')?.click();
      }),
  );
  expect(saved).toHaveLength(2);
  expect(saved[1]).toMatchObject({ underline: true, align: "right" });
});
