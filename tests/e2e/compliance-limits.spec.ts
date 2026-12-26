import path from "node:path";
import { expect, test } from "@playwright/test";
import type { LimitResults } from "./compliance-limits-worker";

const url = `/@fs/${path.resolve("tests/e2e/compliance-limits-worker.ts").replaceAll(path.sep, "/")}`;
const cases = [
  { dictionaryBytes: 0, depth: 1, supported: true },
  { dictionaryBytes: 1_048_576, depth: 1, supported: true },
  { dictionaryBytes: 1_048_577, depth: 1, supported: false },
  { dictionaryBytes: 0, depth: 64, supported: true },
  { dictionaryBytes: 0, depth: 65, supported: false },
];

const codes = [
  "PDFA_FONT_EMBEDDING",
  "PDFA_ID",
  "PDFA_OUTPUT_INTENTS",
  "PDFA_XMP",
  "PDFUA_FIGURE_ALT",
  "PDFUA_LANGUAGE",
  "PDFUA_MARKED",
  "PDFUA_STRUCTURE",
];

test("TypeScript and WASM honor inclusive PDF compliance dictionary limits (#1478)", async ({
  page,
}) => {
  await page.goto("/");
  const results = await page.evaluate(
    async ({ url, samples }) => {
      const worker = new Worker(url, { type: "module" });
      try {
        return await new Promise<LimitResults | null>((resolve) => {
          worker.onmessage = ({ data }) => resolve(data);
          worker.onerror = () => resolve(null);
          worker.postMessage({ wasm: new URL("/vellum-assets/wasm", location.href).href, samples });
        });
      } finally {
        worker.terminate();
      }
    },
    { url, samples: cases.map(({ dictionaryBytes, depth }) => ({ dictionaryBytes, depth })) },
  );

  if (!results) throw new Error("Compliance Worker unavailable");
  expect(results).toHaveLength(cases.length);
  for (const [i, { dictionaryBytes, depth, supported }] of cases.entries()) {
    const label = `dictionaryBytes=${dictionaryBytes}, depth=${depth}`;
    const checks = codes.map((code) => {
      if (!supported) return [code, "unknown"];
      return [code, code === "PDFA_FONT_EMBEDDING" ? "not-applicable" : "pass"];
    });
    const expected = {
      checks,
      profiles: supported ? ["pass", "pass", "pass"] : ["unknown", "unknown", "unknown"],
      legacy: supported ? [1, 1] : [0, 0],
    };
    expect(results[i].ts, `TypeScript ${label}`).toEqual(expected);
    expect(results[i].worker, `WASM ${label}`).toEqual(expected);
  }
});
