import path from "node:path";
import { expect, test } from "@playwright/test";

const url = (file: string) => `/@fs/${path.resolve(file).replaceAll(path.sep, "/")}`;
const fixture = url("tests/e2e/barcode-reader.ts");
const api = url("packages/core/dist/index.js");

for (const kind of ["qr", "code128"] as const) {
  test(`${kind} saved sheet matches and rejects blank or changed labels`, async ({ page }) => {
    await page.goto("/");
    await page.addScriptTag({ path: require.resolve("@zxing/library/umd/index.min.js") });
    const verdict = await page.evaluate(
      async ({ api, fixture, kind }) => {
        try {
          const { inspectSheet }: typeof import("./barcode-reader") = await import(fixture);
          return await inspectSheet(api, kind);
        } catch {
          throw new Error(`${kind} saved setup failed`);
        }
      },
      { api, fixture, kind },
    );
    expect(verdict.saved, `${kind} saved`).toBe("match");
    expect(verdict.blank, `${kind} blank`).toBe("unreadable");
    expect(verdict.changed, `${kind} changed`).toBe("mismatch");
  });
}
