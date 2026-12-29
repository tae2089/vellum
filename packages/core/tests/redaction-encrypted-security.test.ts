import { describe, expect, it } from "vitest";
import { VellumError } from "../src/errors.js";
import { koMessages } from "../src/i18n.js";
import { encodePdfUnicodeString } from "../src/pdf-dict-strip.js";
import { encryptPdfBytes } from "../src/pdf-encryption.js";
import {
  inspectPdfEncryption,
  inspectPdfPermissionAccessLevel,
} from "../src/pdf-encryption-inspect.js";
import { detectPdfEncryptionState } from "../src/pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import type { PdfEncryptionAlgorithm } from "../src/types.js";
import { executeWorkerExtractPages } from "../src/worker/pdf-worker-page-ops.js";
import { runWorkerSaveDocument } from "../src/worker/pdf-worker-save.js";
import { loadPdfBytesHandle, savePdfDocument } from "../src/worker/pdfium-page-ops.js";
import type { PdfiumRuntime } from "../src/worker/pdfium-runtime.js";
import type { PdfiumModule, VellumCoreModule } from "../src/worker/pdfium-types.js";
import { executeWorkerRedactionsAtomic } from "../src/worker/worker-redaction-exec.js";
import { clearRuntimeRemovedSecurity } from "../src/worker/worker-redaction-security.js";
import { HAS_WASM, loadWasm } from "./xlsx-cell/pdf-annot-helpers.js";

function buildPdf(objs: string[], infoObj?: number): Uint8Array {
  let pdf = "%PDF-1.4\n";
  const offs = objs.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return String(at).padStart(10, "0");
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  pdf += offs.map((at) => `${at} 00000 n \n`).join("");
  const info = infoObj ? ` /Info ${infoObj} 0 R` : "";
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R${info} >>\nstartxref\n${xref}\n%%EOF\n`;
  return encodeRawLatin1(pdf);
}

function makeSecretPdf(opts?: { signed?: boolean }): Uint8Array {
  const content =
    "BT /F1 18 Tf 20 200 Td (SECRETKEY) Tj ET\nBT /F1 18 Tf 20 120 Td (KEEPOPEN) Tj ET";
  const sig = opts?.signed ? " /ByteRange [0 1 2 3]" : "";
  return buildPdf(
    [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >>${sig} >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
      `<< /Title ${encodePdfUnicodeString("SECRETKEY Title")} /Author (secret@example.com) >>`,
    ],
    6,
  );
}

function makeType3Pdf(): Uint8Array {
  const content = "BT /F1 20 Tf 20 200 Td (a) Tj ET\nBT /F1 20 Tf 20 120 Td (b) Tj ET";
  const gp = "750 0 d0 0 0 750 750 re f";
  return buildPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 750 750] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /a 6 0 R /b 6 0 R >> /Encoding << /Differences [97 /a /b] >> /FirstChar 97 /LastChar 98 /Widths [750 750] /Resources << >> >>",
    `<< /Length ${gp.length} >>\nstream\n${gp}\nendstream`,
  ]);
}

function findRect(pdfium: PdfiumModule, docHandle: number, term: string) {
  const page = pdfium._FPDF_LoadPage(docHandle, 0);
  const tp = pdfium._FPDFText_LoadPage(page);
  const count = pdfium._FPDFText_CountChars(tp);
  let full = "";
  for (let i = 0; i < count; i++) {
    const cp = pdfium._FPDFText_GetUnicode(tp, i);
    full += cp > 0 ? String.fromCodePoint(cp) : "\u0000";
  }
  const idx = full.indexOf(term);
  if (idx < 0) throw new Error(`term not found: ${term}`);
  const ptr = pdfium._malloc(32);
  let [minL, minB, maxR, maxT] = [1e9, 1e9, -1e9, -1e9];
  for (let i = idx; i < idx + term.length; i++) {
    if (pdfium._FPDFText_GetCharBox(tp, i, ptr, ptr + 8, ptr + 16, ptr + 24)) {
      minL = Math.min(minL, pdfium.HEAPF64[ptr >> 3]);
      maxR = Math.max(maxR, pdfium.HEAPF64[(ptr + 8) >> 3]);
      minB = Math.min(minB, pdfium.HEAPF64[(ptr + 16) >> 3]);
      maxT = Math.max(maxT, pdfium.HEAPF64[(ptr + 24) >> 3]);
    }
  }
  pdfium._free(ptr);
  pdfium._FPDFText_ClosePage(tp);
  pdfium._FPDF_ClosePage(page);
  return {
    x: Math.max(0, (minL - 1) / 300),
    y: Math.max(0, (300 - maxT - 1) / 300),
    width: Math.min(1, (maxR - minL + 2) / 300),
    height: Math.min(1, (maxT - minB + 2) / 300),
  };
}

function extractAllText(pdfium: PdfiumModule, docHandle: number): string {
  const page = pdfium._FPDF_LoadPage(docHandle, 0);
  const tp = pdfium._FPDFText_LoadPage(page);
  const count = pdfium._FPDFText_CountChars(tp);
  let out = "";
  for (let i = 0; i < count; i++) {
    const cp = pdfium._FPDFText_GetUnicode(tp, i);
    if (cp > 0) out += String.fromCodePoint(cp);
  }
  pdfium._FPDFText_ClosePage(tp);
  pdfium._FPDF_ClosePage(page);
  return out;
}

function makeFakeRuntime(
  pdfium: PdfiumModule,
  core: VellumCoreModule | null,
  initial: Uint8Array,
  initialPwd?: string,
) {
  let live = initial;
  let pwd = initialPwd;
  let dirty = false;
  let loaded = loadPdfBytesHandle(pdfium, live, pwd);
  const pages = () => {
    const count = pdfium._FPDF_GetPageCount(loaded.docHandle);
    return Array.from({ length: count }, (_, index) => {
      const p = pdfium._FPDF_LoadPage(loaded.docHandle, index);
      const width = pdfium._FPDF_GetPageWidthF(p);
      const height = pdfium._FPDF_GetPageHeightF(p);
      pdfium._FPDF_ClosePage(p);
      return { pageIndex: index, width, height, rotation: 0 as const };
    });
  };
  const runtime = {
    requireDoc: () => ({
      pdfium,
      docHandle: loaded.docHandle,
      pages: pages(),
      pageCount: pages().length,
    }),
    readDocBytes: () => live,
    getCore: () => core,
    getPassword: () => pwd,
    isDirty: () => dirty,
    requireStore: () => {
      throw new Error("no store");
    },
    reloadPdfBytesPreservingState: (next: Uint8Array, nextPwd?: string | null) => {
      const effectivePwd = nextPwd === null ? undefined : (nextPwd ?? pwd);
      const cand = loadPdfBytesHandle(pdfium, next, effectivePwd, true);
      pdfium._FPDF_CloseDocument(loaded.docHandle);
      pdfium._free(loaded.dataPtr);
      live = next;
      pwd = effectivePwd;
      loaded = cand;
    },
    assertNotCorrupted: () => {},
    markDirty: () => {
      dirty = true;
    },
    invalidateSearchIndex: () => {},
    refreshDocumentInfo: () => ({}),
    replaceStoreHandle: () => {},
    close: () => {
      clearRuntimeRemovedSecurity(runtime);
      pdfium._FPDF_CloseDocument(loaded.docHandle);
      pdfium._free(loaded.dataPtr);
    },
  } as unknown as PdfiumRuntime;
  return { runtime, getBytes: () => live, getPassword: () => pwd };
}

describe.skipIf(!HAS_WASM)("encrypted PDF redaction and exact /P preservation (#3977)", () => {
  it("preserves exact /P flags and denies owner access across all 4 restriction cases (AES-256)", async () => {
    const { pdfium, core } = await loadWasm();
    const cases: Array<{ label: string; flags: number }> = [
      { label: "print + hq-print denied", flags: (~0x0804 & ~0x0000_0000) | 0xffff_f0c0 },
      { label: "copy denied, accessibility kept", flags: (-4 & ~0x0010) | 0x0200 },
      { label: "fill-forms + assembly denied", flags: -4 & ~(0x0100 | 0x0400) },
      { label: "hq-print only denied", flags: -4 & ~0x0800 },
    ];
    for (const c of cases) {
      const expectedFlags = c.flags | 0xffff_f0c0 | 0;
      const enc = encryptPdfBytes(makeSecretPdf(), {
        userPassword: "user-pw",
        ownerPassword: "owner-pw",
        algorithm: "aes-256",
        rawPermissionFlags: expectedFlags,
      }).bytes;
      const { runtime, getBytes } = makeFakeRuntime(pdfium, core, enc, "user-pw");
      try {
        const rect = findRect(pdfium, runtime.requireDoc().docHandle, "SECRETKEY");
        const res = executeWorkerRedactionsAtomic(
          {
            runtime,
            redactedFieldNames: new Set(),
            redactedAnnotNames: new Set(),
            onAnnotationsChanged: () => {},
          },
          [{ pageIndex: 0, rect }],
        );
        expect(res.securityRemoved, c.label).toBeUndefined();
        const saved = getBytes();
        expect(detectPdfEncryptionState(saved), c.label).toBe("encrypted");
        expect(inspectPdfEncryption(saved)?.permissionFlags, c.label).toBe(expectedFlags);
        expect(inspectPdfPermissionAccessLevel(saved, "user-pw"), c.label).toBe("user");
        expect(inspectPdfPermissionAccessLevel(saved, "owner-pw"), c.label).not.toBe("owner");
        expect(JSON.stringify(res), c.label).not.toContain("user-pw");
        expect(JSON.stringify(res), c.label).not.toContain("owner-pw");
      } finally {
        runtime.close();
      }
    }
  });

  it("redacts password-free and owner-opened encrypted PDFs and guards save/flatten/extract", async () => {
    const { pdfium, core } = await loadWasm();
    for (const algorithm of ["rc4-128", "aes-128", "aes-256"] as PdfEncryptionAlgorithm[]) {
      for (const mode of ["empty-user", "owner-opened"] as const) {
        const enc = encryptPdfBytes(makeSecretPdf(), {
          userPassword: mode === "empty-user" ? "" : "user-pw",
          ownerPassword: "owner-pw",
          algorithm,
          rawPermissionFlags: -4 & ~0x0800,
        }).bytes;
        const openPwd = mode === "empty-user" ? undefined : "owner-pw";
        const { runtime, getBytes } = makeFakeRuntime(pdfium, core, enc, openPwd);
        try {
          const rect = findRect(pdfium, runtime.requireDoc().docHandle, "SECRETKEY");
          const res = executeWorkerRedactionsAtomic(
            {
              runtime,
              redactedFieldNames: new Set(),
              redactedAnnotNames: new Set(),
              onAnnotationsChanged: () => {},
            },
            [{ pageIndex: 0, rect }],
          );
          expect(res.securityRemoved, `${algorithm}:${mode}`).toBe(true);
          expect(res.originalEncryption?.permissionFlags).toBe((-4 & ~0x0800) | 0);
          expect(extractAllText(pdfium, runtime.requireDoc().docHandle)).not.toContain("SECRETKEY");
          expect(extractAllText(pdfium, runtime.requireDoc().docHandle)).toContain("KEEPOPEN");
          expect(decodeRawLatin1(getBytes())).not.toContain("SECRETKEY");
          expect(decodeRawLatin1(getBytes())).not.toContain("secret@example.com");

          const bake = () => savePdfDocument(pdfium, runtime.requireDoc().docHandle);
          expect(() =>
            runWorkerSaveDocument(
              runtime,
              undefined,
              bake,
              (b) => b,
              (b) => b,
            ),
          ).toThrow(/security was removed/i);
          expect(() =>
            runWorkerSaveDocument(
              runtime,
              { flatten: true },
              bake,
              (b) => b,
              (b) => b,
            ),
          ).toThrow(/security was removed/i);
          expect(() => executeWorkerExtractPages(runtime, [0])).toThrow(/security was removed/i);

          // Internal workspaceBaseline bypasses prompt for tab-switch snapshots.
          const snap = runWorkerSaveDocument(
            runtime,
            { workspaceBaseline: true },
            bake,
            (b) => b,
            (b) => b,
          );
          expect(snap.byteLength).toBeGreaterThan(100);

          // Explicit save with new encryption produces an encrypted PDF with chosen password.
          const reEnc = new Uint8Array(
            runWorkerSaveDocument(
              runtime,
              { encryption: { userPassword: "new-pw", algorithm: "aes-256" } },
              bake,
              (b) => b,
              (b) => b,
            ),
          );
          expect(detectPdfEncryptionState(reEnc)).toBe("encrypted");
          expect(inspectPdfPermissionAccessLevel(reEnc, "new-pw")).toBe("user");
          expect(() =>
            executeWorkerExtractPages(runtime, [0], undefined, { removeSecurity: true }),
          ).not.toThrow();
        } finally {
          runtime.close();
        }
      }
    }
  });

  it("redacts encrypted Type 3 PDF without rasterizing unmasked searchable text", async () => {
    const { pdfium, core } = await loadWasm();
    const enc = encryptPdfBytes(makeType3Pdf(), {
      userPassword: "user-pw",
      ownerPassword: "owner-pw",
      algorithm: "aes-256",
    }).bytes;
    const { runtime } = makeFakeRuntime(pdfium, core, enc, "user-pw");
    try {
      const rect = findRect(pdfium, runtime.requireDoc().docHandle, "a");
      const res = executeWorkerRedactionsAtomic(
        {
          runtime,
          redactedFieldNames: new Set(),
          redactedAnnotNames: new Set(),
          onAnnotationsChanged: () => {},
        },
        [{ pageIndex: 0, rect }],
      );
      expect(res.rasterizedPages ?? []).toEqual([]);
      const text = extractAllText(pdfium, runtime.requireDoc().docHandle);
      expect(text).not.toContain("a");
      expect(text).toContain("b");
    } finally {
      runtime.close();
    }
  });

  it("keeps signed encrypted PDF signature-break warning after security removal", async () => {
    const { pdfium, core } = await loadWasm();
    const enc = encryptPdfBytes(makeSecretPdf({ signed: true }), {
      userPassword: "",
      ownerPassword: "owner-pw",
      algorithm: "aes-256",
    }).bytes;
    const { runtime } = makeFakeRuntime(pdfium, core, enc, undefined);
    try {
      const rect = findRect(pdfium, runtime.requireDoc().docHandle, "SECRETKEY");
      const res = executeWorkerRedactionsAtomic(
        {
          runtime,
          redactedFieldNames: new Set(),
          redactedAnnotNames: new Set(),
          onAnnotationsChanged: () => {},
        },
        [{ pageIndex: 0, rect }],
      );
      expect(res.securityRemoved).toBe(true);
      const bake = () => savePdfDocument(pdfium, runtime.requireDoc().docHandle);
      expect(() =>
        runWorkerSaveDocument(
          runtime,
          { removeSecurity: true },
          bake,
          (b) => b,
          (b) => b,
        ),
      ).toThrow(/allowBreakingSignatures/);
    } catch (err) {
      if (err instanceof VellumError && /allowBreakingSignatures/.test(err.message)) {
        return;
      }
      throw err;
    } finally {
      runtime.close();
    }
  });

  it("provides localized ko/en strings for the security-removed prompt", () => {
    expect(koMessages.ui.redactionSecurityRemovedTitle).toContain("보안");
    expect(koMessages.ui.redactionSecuritySetNewPassword).toBe("새 암호 설정");
    expect(koMessages.ui.redactionSecuritySaveUnprotected).toBe("보안 없이 저장");
  });
});
