import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { renderFiles, syncFiles } from "../../../tools/wrapper-generator/files.mjs";

it("checks stale and edited files without modifying user code", () => {
  const dir = mkdtempSync(join(tmpdir(), "vellum-check-"));
  const path = "packages/probe/src/test.ts";
  try {
    const files = renderFiles({ [path]: "export const value=1;" });
    syncFiles(dir, files, false);
    syncFiles(dir, files, true);
    const file = join(dir, path);
    writeFileSync(file, `${files[path]}// edit`);
    expect(() => syncFiles(dir, files, true)).toThrow(/test.ts/);
    syncFiles(dir, files, false);
    expect(() => syncFiles(dir, {}, true)).toThrow(/test.ts/);
    syncFiles(dir, {}, false);
    writeFileSync(file, "manual");
    expect(() => syncFiles(dir, files, false)).toThrow(/unowned/);
    expect(readFileSync(file, "utf8")).toBe("manual");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
