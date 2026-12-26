import path from "node:path";
import { expect, test } from "@playwright/test";
import type { PdfGcCase } from "./pdf-gc-fixture";

const fixture = `/@fs/${path.resolve("tests/e2e/pdf-gc-fixture.ts").replaceAll(path.sep, "/")}`;

// List the expected survivors separately from the fixture and both analyzers.
const duplicate = { removed: 1, deduplicated: 1, kept: [1, 2, 3, 4, 5, 6, 9] };
const unique = { removed: 1, deduplicated: 0, kept: [1, 2, 3, 4, 5, 6, 7, 9] };
const expected = {
  duplicate,
  unique,
  references: duplicate,
  indirect: duplicate,
  dictionary: unique,
  generation: unique,
  "line-ending": unique,
  mixed: unique,
  "no-root": { removed: 0, deduplicated: 0, kept: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
} satisfies Record<PdfGcCase, typeof unique>;

test("real WASM and TypeScript agree on GC and keep both page renders intact (#1482)", async ({
  page,
}) => {
  await page.goto("/");
  const results = await page.evaluate(async (url) => {
    const { createPdfGcSession, pdfGcCases }: typeof import("./pdf-gc-fixture") = await import(url);
    const session = await createPdfGcSession();
    try {
      const reports = [];
      for (const kind of pdfGcCases) reports.push({ kind, ...(await session.compare(kind)) });
      return reports;
    } finally {
      session.dispose();
    }
  }, fixture);

  expect(results.map(({ kind }) => kind)).toEqual(Object.keys(expected));
  for (const { kind, ts, wasm, pageMatch } of results) {
    expect(ts, `${kind} TypeScript`).toEqual(expected[kind]);
    expect(wasm, `${kind} WASM`).toEqual(ts);
    expect(pageMatch, `${kind} PDFium pixels`).toBe(kind === "no-root" ? null : true);
  }
});
