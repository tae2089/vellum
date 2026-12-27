import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { VellumError } from "../src/errors.js";
import {
  exportHwpDocument,
  isHwpEncryptionSupportedFormat,
  type RhwpDocumentExportHandle,
  type RhwpExportableDocument,
} from "../src/worker/hwp-export-ops.js";

const require = createRequire(import.meta.url);

interface RealRhwpDoc extends RhwpExportableDocument {
  createBlankDocument(): void;
  insertText?(sec: number, para: number, offset: number, text: string): void;
  getTextFileText(): string;
  free(): void;
}

interface RealRhwpModule {
  initSync(arg: { module: Uint8Array }): void;
  // biome-ignore lint/style/useNamingConvention: @rhwp/core WASM class export
  HwpDocument: {
    createEmpty(): RealRhwpDoc;
    new (bytes: Uint8Array): RealRhwpDoc;
    openWithPassword(bytes: Uint8Array, password: string): RealRhwpDoc;
  };
}

let rhwp: RealRhwpModule;

beforeAll(async () => {
  const pkgDir = path.dirname(require.resolve("@rhwp/core/package.json"));
  const mod = (await import(path.join(pkgDir, "rhwp.js"))) as RealRhwpModule;
  mod.initSync({ module: fs.readFileSync(path.join(pkgDir, "rhwp_bg.wasm")) });
  rhwp = mod;
});

function createSyntheticDoc(text: string): RealRhwpDoc {
  const doc = rhwp.HwpDocument.createEmpty();
  doc.createBlankDocument();
  doc.insertText?.(0, 0, 0, text);
  return doc;
}

function makeHandle(
  bytes: number[],
  warnings: string[] = [],
): {
  handle: RhwpDocumentExportHandle;
  freeSpy: ReturnType<typeof vi.fn>;
} {
  const freeSpy = vi.fn();
  return {
    freeSpy,
    handle: {
      takeBytes: () => new Uint8Array(bytes),
      contentLoss: () => JSON.stringify({ warnings }),
      free: freeSpy,
    },
  };
}

describe("Phase 94-1 (#1183): fail-closed HWP encrypted export", () => {
  it("reports format encryption support accurately", () => {
    expect(isHwpEncryptionSupportedFormat("hwp")).toBe(true);
    expect(isHwpEncryptionSupportedFormat("hwpx")).toBe(true);
    expect(isHwpEncryptionSupportedFormat("hml")).toBe(false);
  });

  it.each(["hwp", "hwpx"] as const)(
    "fails closed when %s encryption method is missing instead of returning plaintext",
    (format) => {
      const plainSpy = vi.fn(() => new Uint8Array([1, 2, 3]));
      const reportSpy = vi.fn(() => makeHandle([4, 5, 6]).handle);
      const doc: RhwpExportableDocument =
        format === "hwp"
          ? { exportHwp: plainSpy, exportHwpWithReport: reportSpy }
          : { exportHwpx: plainSpy, exportHwpxWithReport: reportSpy };

      expect(() =>
        exportHwpDocument(doc, { format, password: "test-pass-synthetic", includeReport: true }),
      ).toThrowError(VellumError);

      try {
        exportHwpDocument(doc, { format, password: "secret-should-not-leak" });
      } catch (err) {
        expect(err).toBeInstanceOf(VellumError);
        expect((err as VellumError).code).toBe("PAGE_OPERATION_FAILED");
        expect((err as Error).message).not.toContain("secret-should-not-leak");
      }

      expect(plainSpy).not.toHaveBeenCalled();
      expect(reportSpy).not.toHaveBeenCalled();
    },
  );

  it("fails closed for HML when a non-empty password is requested", () => {
    const hmlSpy = vi.fn(() => "<HWPML/>");
    expect(() =>
      exportHwpDocument({ exportHml: hmlSpy }, { format: "hml", password: "test-pass-synthetic" }),
    ).toThrowError(/HML export does not support password encryption/);
    expect(hmlSpy).not.toHaveBeenCalled();

    // Empty string password explicitly exports plaintext with encrypted: false.
    const plain = exportHwpDocument({ exportHml: hmlSpy }, { format: "hml", password: "" });
    expect(plain.encrypted).toBe(false);
    expect(plain.contentLoss).toBeNull();
    expect(hmlSpy).toHaveBeenCalledTimes(1);
  });

  it("returns both encrypted bytes and loss report when withPasswordAndReport exists", () => {
    const { handle, freeSpy } = makeHandle([7, 8, 9], ["macro-dropped"]);
    const combinedSpy = vi.fn(() => handle);
    const pwOnlySpy = vi.fn(() => new Uint8Array([0]));
    const doc: RhwpExportableDocument = {
      exportHwpxWithPassword: pwOnlySpy,
      exportHwpxWithPasswordAndReport: combinedSpy,
    };

    const res = exportHwpDocument(doc, {
      format: "hwpx",
      password: "synthetic-pw",
      includeReport: true,
    });
    expect(res.encrypted).toBe(true);
    expect(Array.from(res.bytes)).toEqual([7, 8, 9]);
    expect(res.contentLoss?.items).toEqual(["macro-dropped"]);
    expect(combinedSpy).toHaveBeenCalledWith("synthetic-pw");
    expect(pwOnlySpy).not.toHaveBeenCalled();
    expect(freeSpy).toHaveBeenCalledTimes(1);
  });

  it("falls back to password-only export with contentLoss: null when combined API is absent", () => {
    const pwSpy = vi.fn(() => new Uint8Array([9, 9]));
    const plainReportSpy = vi.fn(() => makeHandle([1, 1]).handle);
    const res = exportHwpDocument(
      { exportHwpWithPassword: pwSpy, exportHwpWithReport: plainReportSpy },
      { format: "hwp", password: "synthetic-pw", includeReport: true },
    );
    expect(res.encrypted).toBe(true);
    expect(res.contentLoss).toBeNull();
    expect(pwSpy).toHaveBeenCalledWith("synthetic-pw");
    expect(plainReportSpy).not.toHaveBeenCalled();
  });

  it("marks plaintext HWP/HWPX exports (including empty password) as encrypted: false", () => {
    const h = makeHandle([10, 11]);
    const res = exportHwpDocument(
      { exportHwpWithReport: () => h.handle, exportHwp: () => new Uint8Array([1]) },
      { format: "hwp", password: "", includeReport: true },
    );
    expect(res.encrypted).toBe(false);
    expect(res.contentLoss?.items).toEqual([]);
    expect(h.freeSpy).toHaveBeenCalledTimes(1);
  });

  it("frees combined handle even when reading bytes fails", () => {
    const freeSpy = vi.fn();
    expect(() =>
      exportHwpDocument(
        {
          exportHwpWithPasswordAndReport: () => ({
            takeBytes: () => {
              throw new Error("read failed");
            },
            contentLoss: () => "[]",
            free: freeSpy,
          }),
        },
        { format: "hwp", password: "synthetic-pw", includeReport: true },
      ),
    ).toThrow(/read failed/);
    expect(freeSpy).toHaveBeenCalledTimes(1);
  });

  it("uses only withPasswordAndReport when includeReport is false and withPassword is absent", () => {
    const { handle, freeSpy } = makeHandle([3, 4], ["ignored"]);
    const res = exportHwpDocument(
      { exportHwpxWithPasswordAndReport: () => handle },
      { format: "hwpx", password: "synthetic-pw", includeReport: false },
    );
    expect(res.encrypted).toBe(true);
    expect(res.contentLoss).toBeNull();
    expect(freeSpy).toHaveBeenCalledTimes(1);
  });

  it.each(["hwp", "hwpx"] as const)(
    "real @rhwp/core %s encrypted export cannot be opened without the password",
    (format) => {
      const sentinel = "Synthetic Vellum Encryption Roundtrip";
      const password = "vellum-test-only-pw";
      const doc = createSyntheticDoc(sentinel);
      try {
        const encrypted = exportHwpDocument(doc, {
          format,
          password,
          includeReport: true,
        });
        expect(encrypted.encrypted).toBe(true);
        expect(encrypted.bytes.byteLength).toBeGreaterThan(100);
        expect(encrypted.contentLoss).not.toBeNull();

        // Opening without a password MUST fail.
        expect(() => new rhwp.HwpDocument(encrypted.bytes)).toThrow();

        // Opening with wrong password MUST fail.
        expect(() => rhwp.HwpDocument.openWithPassword(encrypted.bytes, "wrong-pw")).toThrow();

        // Opening with the correct password succeeds and preserves content.
        const reopened = rhwp.HwpDocument.openWithPassword(encrypted.bytes, password);
        try {
          expect(JSON.parse(reopened.getTextFileText())).toContain(sentinel);
        } finally {
          reopened.free();
        }
      } finally {
        doc.free();
      }
    },
  );
});
