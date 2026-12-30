import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { StampBox } from "./barcode-page-fixture";

const url = (file: string) => `/@fs/${path.resolve(file).replaceAll(path.sep, "/")}`;
const fixture = url("tests/e2e/barcode-reader.ts");
const api = url("packages/core/dist/index.js");

async function inspectSavedBarcode(page: Page, kind: "qr" | "code128", box?: StampBox) {
  await page.goto("/");
  await page.addScriptTag({ path: require.resolve("@zxing/library/umd/index.min.js") });
  return page.evaluate(
    async ({ api, fixture, kind, box }) => {
      try {
        const { inspectSheet }: typeof import("./barcode-reader") = await import(fixture);
        return await inspectSheet(api, kind, box);
      } catch {
        throw new Error(`${kind} saved setup failed`);
      }
    },
    { api, fixture, kind, box },
  );
}

for (const kind of ["qr", "code128"] as const) {
  test(`${kind} saved sheet matches and rejects blank or changed labels`, async ({ page }) => {
    const verdict = await inspectSavedBarcode(page, kind);
    expect(verdict.saved, `${kind} saved`).toBe("match");
    expect(verdict.blank, `${kind} blank`).toBe("unreadable");
    expect(verdict.changed, `${kind} changed`).toBe("mismatch");
  });
}

for (const box of [
  { width: 100, height: 50 },
  { width: 50, height: 100 },
]) {
  test(`saved QR fits and decodes in a ${box.width} by ${box.height} stamp region #4182`, async ({
    page,
  }) => {
    const verdict = await inspectSavedBarcode(page, "qr", box);
    expect(verdict.saved).toBe("match");
  });
}
