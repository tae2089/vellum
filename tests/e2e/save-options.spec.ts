import path from "node:path";
import { expect, test } from "@playwright/test";
import { buildVersionPdf } from "./range-version-fixture";

const core = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;

test("an old request for metadata removal cannot return ordinary saved bytes (#1159)", async ({
  page,
}) => {
  await page.goto("/");
  const result = await page.evaluate(
    async ({ core, pdf }) => {
      const {
        VellumEngine,
        verifyRedactionIntegrity,
      }: typeof import("../../packages/core/src/index.js") = await import(core);
      const engine = new VellumEngine();
      try {
        await engine.load(new TextEncoder().encode(pdf));
        let code: string | undefined;
        try {
          // Simulate a caller built with the old JavaScript API.
          const legacy = { scrubMetadata: true, includeAnnotations: true };
          await engine.saveDocument(legacy);
        } catch (error) {
          code = (error as { code?: string }).code;
        }
        const saved = await engine.saveDocument();
        const report = verifyRedactionIntegrity(saved, ["%PDF-"]);
        const reopened = await engine.load(saved);
        return {
          code,
          pages: reopened.pageCount,
          foundHeader: report.leakedTerms.includes("%PDF-"),
        };
      } finally {
        engine.dispose();
      }
    },
    { core, pdf: buildVersionPdf("A").toString("ascii") },
  );
  expect(result).toEqual({ code: "PAGE_OPERATION_FAILED", pages: 2, foundHeader: true });
});
