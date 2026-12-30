import { describe, expect, it } from "vitest";
import { encryptPdfBytes } from "../src/pdf-encryption.js";
import {
  getDocumentPermissionSummary,
  inspectPdfEncryption,
  inspectPdfPermissionAccessLevel,
} from "../src/pdf-encryption-inspect.js";
import { detectPdfEncryptionState } from "../src/pdf-object-parser.js";
import { encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import type { PdfEncryptionAlgorithm } from "../src/types.js";
import { addStoreAnnotation } from "../src/worker/annotation-store-bridge.js";
import {
  executeWorkerExtractPages,
  extractCurrentPages,
} from "../src/worker/pdf-worker-page-ops.js";
import { readPermissionInfo } from "../src/worker/pdfium-document.js";
import { loadPdfBytesHandle } from "../src/worker/pdfium-page-ops.js";
import type { PdfiumRuntime } from "../src/worker/pdfium-runtime.js";
import type { PdfiumModule, VellumCoreModule } from "../src/worker/pdfium-types.js";
import { HAS_WASM, loadWasm } from "./xlsx-cell/pdf-annot-helpers.js";

function buildMultiPagePdf(pageCount = 3): Uint8Array {
  const objs: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${Array.from({ length: pageCount }, (_, i) => `${3 + i * 2} 0 R`).join(" ")}] /Count ${pageCount} >>`,
  ];
  const fontObjNum = 3 + pageCount * 2;
  for (let i = 0; i < pageCount; i++) {
    const contentObjNum = 4 + i * 2;
    const text = `BT /F1 18 Tf 40 200 Td (Page ${i + 1} Content) Tj ET`;
    objs.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Contents ${contentObjNum} 0 R /Resources << /Font << /F1 ${fontObjNum} 0 R >> >> >>`,
    );
    objs.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
  }
  objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  let pdf = "%PDF-1.4\n";
  const offs = objs.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return String(at).padStart(10, "0");
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  pdf += offs.map((at) => `${at} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return encodeRawLatin1(pdf);
}

function makeRuntime(
  pdfium: PdfiumModule,
  core: VellumCoreModule,
  bytes: Uint8Array,
  password?: string,
  pageCount = 3,
) {
  const { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, bytes, password);
  const storeHandle = core._vellum_rs_store_create();
  const pages = Array.from({ length: pageCount }, (_, i) => ({
    pageIndex: i,
    width: 400,
    height: 300,
    rotation: 0 as const,
  }));
  const runtime = {
    assertNotCorrupted: () => {},
    getPassword: () => password,
    readDocBytes: () => bytes,
    hasFullDocBytes: () => true,
    isDirty: () => false,
    requireDoc: () => ({ pdfium, docHandle, pageCount: pages.length, pages }),
    requireStore: () => ({ core, storeHandle }),
    getCore: () => core,
  } as unknown as PdfiumRuntime;
  return {
    runtime,
    storeHandle,
    dispose: () => {
      core._vellum_rs_store_destroy(storeHandle);
      pdfium._FPDF_CloseDocument(docHandle);
      pdfium._free(dataPtr);
    },
  };
}

function openPageCount(pdfium: PdfiumModule, bytes: Uint8Array, password?: string): number {
  const { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, bytes, password);
  try {
    return pdfium._FPDF_GetPageCount(docHandle);
  } finally {
    pdfium._FPDF_CloseDocument(docHandle);
    pdfium._free(dataPtr);
  }
}

const ALGORITHMS: PdfEncryptionAlgorithm[] = ["rc4-128", "aes-128", "aes-256"];

describe.skipIf(!HAS_WASM)("encrypted PDF page extraction (#4004)", () => {
  it("preserves encryption, exact /P flags, and user access across rc4-128/aes-128/aes-256", async () => {
    const { pdfium, core } = await loadWasm();
    const base = buildMultiPagePdf(3);
    // Restricted: print=false, copy=true, modify=false, annotate=false, plus hidden bit 0x0400 cleared.
    const rawFlags = (-4 & ~(0x0004 | 0x0800 | 0x0008 | 0x0400 | 0x0020 | 0x0100)) | 0;

    for (const algorithm of ALGORITHMS) {
      const enc = encryptPdfBytes(base, {
        userPassword: "user-pw",
        ownerPassword: "owner-pw",
        algorithm,
        rawPermissionFlags: rawFlags,
      });
      const ctx = makeRuntime(pdfium, core, enc.bytes, "user-pw", 3);
      try {
        for (const indices of [[0], [0, 2]]) {
          const out = new Uint8Array(executeWorkerExtractPages(ctx.runtime, indices).pdfBytes);
          expect(detectPdfEncryptionState(out), `${algorithm} ${indices}`).toBe("encrypted");
          expect(openPageCount(pdfium, out, "user-pw"), `${algorithm} pages`).toBe(indices.length);
          expect(() => openPageCount(pdfium, out, undefined)).toThrow();
          const info = inspectPdfEncryption(out);
          expect(info?.algorithm, `${algorithm} alg`).toBe(algorithm);
          expect(info?.permissionFlags, `${algorithm} /P`).toBe(enc.permissionFlags);
          expect(
            inspectPdfPermissionAccessLevel(out, "user-pw"),
            `${algorithm} user must not become owner`,
          ).toBe("user");
        }
      } finally {
        ctx.dispose();
      }
    }
  });

  it("refuses silent unprotected extraction for password-free restricted and owner-opened PDFs", async () => {
    const { pdfium, core } = await loadWasm();
    const base = buildMultiPagePdf(2);

    for (const algorithm of ALGORITHMS) {
      const passwordFree = encryptPdfBytes(base, {
        userPassword: "",
        ownerPassword: "owner-only",
        algorithm,
        permissions: { print: false, copy: true, modify: false, annotate: false },
      });
      const freeCtx = makeRuntime(pdfium, core, passwordFree.bytes, undefined, 2);
      try {
        expect(() => executeWorkerExtractPages(freeCtx.runtime, [0])).toThrow(
          /Cannot preserve existing user\/owner passwords/,
        );
        try {
          executeWorkerExtractPages(freeCtx.runtime, [0]);
        } catch (err) {
          expect((err as { details?: Record<string, string> }).details).toMatchObject({
            requiresOwnerPasswordDecision: "true",
            algorithm,
            permissionFlags: String(passwordFree.permissionFlags),
            hasRestrictions: "true",
          });
        }
        // Explicit removeSecurity: true is honored.
        const plain = new Uint8Array(
          executeWorkerExtractPages(freeCtx.runtime, [0], undefined, { removeSecurity: true })
            .pdfBytes,
        );
        expect(detectPdfEncryptionState(plain)).toBe("unencrypted");
        expect(openPageCount(pdfium, plain)).toBe(1);

        // Explicit encryption is honored.
        const reEnc = new Uint8Array(
          executeWorkerExtractPages(freeCtx.runtime, [0], undefined, {
            encryption: {
              userPassword: "new-user",
              algorithm,
              permissions: { print: false, copy: true, modify: false, annotate: false },
            },
          }).pdfBytes,
        );
        expect(detectPdfEncryptionState(reEnc)).toBe("encrypted");
        expect(getDocumentPermissionSummary(reEnc, "new-user")?.accessLevel).toBe("user");

        // Contradictory options are rejected.
        expect(() =>
          executeWorkerExtractPages(freeCtx.runtime, [0], undefined, {
            removeSecurity: true,
            encryption: { userPassword: "pw", algorithm },
          }),
        ).toThrow(/Incompatible save options/);
      } finally {
        freeCtx.dispose();
      }

      const withBoth = encryptPdfBytes(base, {
        userPassword: "user-pw",
        ownerPassword: "owner-pw",
        algorithm,
        permissions: { print: false, copy: true, modify: false, annotate: false },
      });
      const ownerCtx = makeRuntime(pdfium, core, withBoth.bytes, "owner-pw", 2);
      try {
        expect(() => executeWorkerExtractPages(ownerCtx.runtime, [0])).toThrow(
          /Cannot preserve existing user\/owner passwords/,
        );
      } finally {
        ownerCtx.dispose();
      }
    }
  });

  it("preserves encryption and /P when extracting pages with overlay annotations (#4004)", async () => {
    const { pdfium, core } = await loadWasm();
    const base = buildMultiPagePdf(3);
    const enc = encryptPdfBytes(base, {
      userPassword: "user-pw",
      ownerPassword: "owner-pw",
      algorithm: "aes-256",
      permissions: { print: false, copy: true, modify: true, annotate: true },
    });
    const ctx = makeRuntime(pdfium, core, enc.bytes, "user-pw", 3);
    try {
      addStoreAnnotation(core, ctx.storeHandle, {
        id: "annot-1",
        pageIndex: 0,
        rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.05 },
        color: { r: 255, g: 0, b: 0, a: 128 },
        author: "tester",
        createdAt: new Date().toISOString(),
        kind: { type: "highlight", quads: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.05 }] },
      });
      const out = new Uint8Array(
        (await extractCurrentPages(ctx.runtime, [0, 2], new Set(), () => {})).pdfBytes,
      );
      expect(detectPdfEncryptionState(out)).toBe("encrypted");
      expect(openPageCount(pdfium, out, "user-pw")).toBe(2);
      const info = inspectPdfEncryption(out);
      expect(info?.algorithm).toBe("aes-256");
      expect(info?.permissionFlags).toBe(enc.permissionFlags);
      expect(inspectPdfPermissionAccessLevel(out, "user-pw")).toBe("user");
    } finally {
      ctx.dispose();
    }

    // Password-free restricted PDF with annotation also prompts/rejects without explicit decision.
    const free = encryptPdfBytes(base, {
      userPassword: "",
      ownerPassword: "owner-pw",
      algorithm: "aes-256",
      permissions: { print: false, copy: true, modify: false, annotate: true },
    });
    const freeCtx = makeRuntime(pdfium, core, free.bytes, undefined, 3);
    try {
      addStoreAnnotation(core, freeCtx.storeHandle, {
        id: "annot-2",
        pageIndex: 0,
        rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.05 },
        color: { r: 0, g: 255, b: 0, a: 128 },
        author: "tester",
        createdAt: new Date().toISOString(),
        kind: { type: "highlight", quads: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.05 }] },
      });
      await expect(extractCurrentPages(freeCtx.runtime, [0], new Set(), () => {})).rejects.toThrow(
        /Cannot preserve existing user\/owner passwords/,
      );
    } finally {
      freeCtx.dispose();
    }
  });

  it("keeps unencrypted PDF extraction unencrypted", async () => {
    const { pdfium, core } = await loadWasm();
    const base = buildMultiPagePdf(2);
    const ctx = makeRuntime(pdfium, core, base, undefined, 2);
    try {
      const out = new Uint8Array(executeWorkerExtractPages(ctx.runtime, [1]).pdfBytes);
      expect(detectPdfEncryptionState(out)).toBe("unencrypted");
      expect(openPageCount(pdfium, out)).toBe(1);
      expect(readPermissionInfo(base, undefined)).toBeUndefined();
    } finally {
      ctx.dispose();
    }
  });

  it("reports declarative canPreserveEncryption for user, owner, and password-free sessions (#4040)", () => {
    const base = buildMultiPagePdf(1);
    const enc = encryptPdfBytes(base, {
      userPassword: "u",
      ownerPassword: "o",
      algorithm: "aes-256",
      permissions: { print: false, copy: true, modify: false, annotate: false },
    });
    expect(readPermissionInfo(enc.bytes, "u")?.canPreserveEncryption).toBe(true);
    expect(readPermissionInfo(enc.bytes, "o")?.canPreserveEncryption).toBe(false);
    expect(readPermissionInfo(enc.bytes, "u")?.encryption).toMatchObject({
      algorithm: "aes-256",
      permissionFlags: enc.permissionFlags,
      hasRestrictions: true,
    });
  });
});
