import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as inspection from "../src/pdf-encryption-inspect.js";
import { WorkerProgressiveController } from "../src/worker/pdf-worker-progressive.js";
import * as pageOps from "../src/worker/pdfium-page-ops.js";
import { ProgressivePdfSession } from "../src/worker/pdfium-progressive.js";
import { PdfiumRuntime } from "../src/worker/pdfium-runtime.js";

function fixture(name: string): Uint8Array {
  return readFileSync(new URL(`../../../tests/fixtures/${name}.pdf`, import.meta.url));
}

function createRuntime() {
  const runtime = new PdfiumRuntime();
  const load = vi
    .spyOn(pageOps, "loadPdfBytesHandle")
    .mockReturnValue({ docHandle: 1, dataPtr: 8 });
  // biome-ignore-start lint/style/useNamingConvention: Mock matches external C ABI symbols
  Object.assign(runtime, {
    pdfium: {
      _malloc: () => 16,
      _free: vi.fn(),
      _FPDF_GetPageCount: () => 2,
      _FPDF_GetPageSizeByIndex: () => 0,
      _FPDFBookmark_GetFirstChild: () => 0,
      _FPDF_CloseDocument: vi.fn(),
    },
    core: {
      _vellum_rs_store_create: () => 1,
      _vellum_rs_store_destroy: vi.fn(),
    },
  });
  // biome-ignore-end lint/style/useNamingConvention: Mock matches external C ABI symbols
  return { runtime, load };
}

afterEach(() => vi.restoreAllMocks());

describe("Worker PDF document permissions", () => {
  it("forwards the public summary once per open and preserves it through page edits", () => {
    const bytes = fixture("encrypted-sample");
    const password = "vellum123"; // Synthetic fixture shared with url-password-and-range.spec.ts.
    const expected = inspection.getDocumentPermissionSummary(bytes, password);
    expect(expected).toMatchObject({
      permissions: { annotate: true, copy: true, modify: true, print: true },
      openedWithOwnerPassword: false,
      accessLevel: "user",
    });
    const inspect = vi.spyOn(inspection, "getDocumentPermissionSummary");
    const { runtime } = createRuntime();
    const info = runtime.open(bytes, "example.pdf", password);
    expect(info.permissions).toEqual(expected?.permissions);
    expect(info.openedWithOwnerPassword).toBe(expected?.openedWithOwnerPassword);
    expect(info.permissionAccessLevel).toBe(expected?.accessLevel);
    expect(info).not.toHaveProperty("permissionFlags");
    expect(info).not.toHaveProperty("hasRestrictions");
    expect(info).not.toHaveProperty("password");
    expect(runtime.refreshDocumentInfo()).toEqual(info);
    expect(runtime.reloadPdfBytesPreservingState(bytes)).toEqual(info);
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(inspect.mock.calls[0]?.[0] === bytes).toBe(true);
    expect(inspect.mock.calls[0]?.[1] === password).toBe(true);
  });

  it("passes restricted user permissions through an existing full-byte Range fallback", async () => {
    const { runtime } = createRuntime();
    const permissions = { modify: false, annotate: false };
    vi.spyOn(inspection, "getDocumentPermissionSummary").mockReturnValue({
      permissions,
      openedWithOwnerPassword: false,
      accessLevel: "user",
      permissionFlags: 0,
      hasRestrictions: true,
    });
    vi.spyOn(ProgressivePdfSession, "open").mockResolvedValue({
      ok: false,
      fallbackBytes: fixture("encrypted-sample"),
    });
    const response = await new WorkerProgressiveController().handleRequest(
      runtime,
      { id: 1, type: "openProgressive", url: "https://example.test/a.pdf", fileName: "a.pdf" },
      vi.fn(),
    );
    expect(response).toMatchObject({
      ok: true,
      document: { permissions, openedWithOwnerPassword: false, permissionAccessLevel: "user" },
      stats: { fallbackToFullGet: true },
    });
  });

  it("keeps owner status on failed replacement, then clears it on an ordinary PDF", () => {
    const inspect = vi.spyOn(inspection, "getDocumentPermissionSummary").mockReturnValue({
      permissions: { modify: false, copy: false },
      openedWithOwnerPassword: true,
      accessLevel: "owner",
      permissionFlags: 0,
      hasRestrictions: true,
    });
    const { runtime, load } = createRuntime();
    const info = runtime.open(fixture("encrypted-sample"), "owner.pdf", "synthetic-owner");
    expect(info.openedWithOwnerPassword).toBe(true);
    expect(info.permissionAccessLevel).toBe("owner");
    expect(info.permissions).toEqual({ modify: false, copy: false });
    load.mockImplementationOnce(() => {
      throw new Error("open failed");
    });
    expect(() => runtime.open(fixture("encrypted-sample"), "other.pdf")).toThrow("open failed");
    expect(runtime.refreshDocumentInfo()).toEqual(info);
    const plain = runtime.open(fixture("korean-sample"), "plain.pdf");
    expect(plain).not.toHaveProperty("permissions");
    expect(plain).not.toHaveProperty("openedWithOwnerPassword");
    expect(plain).not.toHaveProperty("permissionAccessLevel");
    expect(inspect).toHaveBeenCalledTimes(1);
  });

  it("does not fail a successful open when advisory metadata is unavailable", () => {
    const { runtime } = createRuntime();
    vi.spyOn(inspection, "getDocumentPermissionSummary").mockImplementation(() => {
      throw new Error("metadata unavailable");
    });
    const info = runtime.open(fixture("encrypted-sample"), "example.pdf");
    expect(info.pageCount).toBe(2);
    expect(info).not.toHaveProperty("permissions");
    expect(info).not.toHaveProperty("openedWithOwnerPassword");
  });
});
