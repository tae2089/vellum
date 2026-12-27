import { describe, expect, it } from "vitest";
import { createDefaultAdapters } from "../src/default-adapters.js";
import { VellumEngine } from "../src/engine.js";
import { findMatchingAdapter } from "../src/engine-state.js";
import { formatErrorMessage } from "../src/i18n.js";
import type { DocumentAdapter } from "../src/types.js";

const END = 0xfffffffe;
const NONE = 0xffffffff;
const SECTOR = 512;

function writeEntry(view: DataView, i: number, name: string, streams: number) {
  const root = i === 0;
  const base = SECTOR * 2 + i * 128;
  for (const [at, char] of [...name].entries()) {
    view.setUint16(base + at * 2, char.charCodeAt(0), true);
  }
  view.setUint16(base + 64, (name.length + 1) * 2, true);
  view.setUint8(base + 66, root ? 5 : 2);
  view.setUint32(base + 68, NONE, true);
  view.setUint32(base + 72, !root && i < streams ? i + 1 : NONE, true);
  view.setUint32(base + 76, root ? 1 : NONE, true);
  view.setUint32(base + 116, root ? END : 1 + i, true);
  view.setUint32(base + 120, root ? 0 : SECTOR, true);
}

/** A minimal OLE2 container: header, FAT, one directory sector, then one sector per stream. */
function oleFile(streams: string[]): Uint8Array {
  const out = new Uint8Array(SECTOR * (3 + streams.length));
  const view = new DataView(out.buffer);
  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  view.setUint16(26, 3, true);
  view.setUint16(28, 0xfffe, true);
  view.setUint16(30, 9, true);
  view.setUint16(32, 6, true);
  view.setUint32(44, 1, true);
  view.setUint32(48, 1, true);
  view.setUint32(60, END, true);
  view.setUint32(68, END, true);
  for (let i = 0; i < 109; i++) view.setUint32(76 + i * 4, i === 0 ? 0 : NONE, true);

  for (let i = 0; i < 128; i++) {
    const used = i === 0 ? 0xfffffffd : i < 2 + streams.length ? END : NONE;
    view.setUint32(SECTOR + i * 4, used, true);
  }
  for (const [i, name] of ["Root Entry", ...streams].entries()) {
    writeEntry(view, i, name, streams.length);
  }
  return out;
}

const encrypted = () => oleFile(["EncryptionInfo", "EncryptedPackage"]);
const match = (bytes: Uint8Array, fileName: string, adapters = createDefaultAdapters()) =>
  findMatchingAdapter(adapters, { bytes, fileName, mimeType: "" });

describe("password-protected Office files (#2683)", () => {
  it.each(["report.docx", "report.xlsx", "report.pptx", "report"])(
    "rejects %s with a clear error",
    async (fileName) => {
      const engine = new VellumEngine();
      await expect(engine.load(new File([encrypted()], fileName))).rejects.toMatchObject({
        code: "OFFICE_ENCRYPTED_UNSUPPORTED",
      });
      expect(engine.getState().errorCode).toBe("OFFICE_ENCRYPTED_UNSUPPORTED");
      engine.dispose();
    },
  );

  it("explains the error in both languages", () => {
    expect(formatErrorMessage("OFFICE_ENCRYPTED_UNSUPPORTED", "en")).toMatch(/password/i);
    expect(formatErrorMessage("OFFICE_ENCRYPTED_UNSUPPORTED", "ko")).toMatch(/암호/);
  });

  it("does not claim a damaged or other OLE file is encrypted", () => {
    const damaged = [encrypted().slice(0, 700), encrypted().fill(0xaa, SECTOR * 2)];
    const other = [oleFile(["FileHeader", "DocInfo"]), oleFile(["EncryptionInfo"])];
    for (const bytes of [...damaged, ...other]) {
      let code: unknown;
      try {
        match(bytes, "report.docx");
      } catch (err) {
        code = (err as { code?: unknown }).code;
      }
      expect(code).not.toBe("OFFICE_ENCRYPTED_UNSUPPORTED");
    }
  });

  it("lets a host adapter that supports encrypted files open them", () => {
    const custom = {
      id: "decrypting",
      canHandle: () => true,
    } as unknown as DocumentAdapter;
    expect(match(encrypted(), "report.docx", [custom, ...createDefaultAdapters()])).toBe(custom);
  });
});
