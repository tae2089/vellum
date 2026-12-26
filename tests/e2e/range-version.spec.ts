import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { buildVersionPdf, routeVersionPdf, type VersionScenario } from "./range-version-fixture";

const core = path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/");
const loaders = ["resolveDocumentSource", "ProgressivePdfLoader"] as const;
type Loader = (typeof loaders)[number];

async function loadVersion(page: Page, mode: Loader, url: string, chunkSize: number) {
  return page.evaluate(
    async ({ api, mode, url, chunkSize }) => {
      const {
        resolveDocumentSource,
        ProgressivePdfLoader,
        PdfWorkerClient,
        VellumError,
      }: typeof import("../../packages/core/src/index.js") = await import(api);
      let bytes: Uint8Array;
      if (mode === "resolveDocumentSource") {
        bytes = (
          await resolveDocumentSource(url, { rangeChunkSize: chunkSize, rangeConcurrency: 1 })
        ).bytes;
      } else {
        const loader = new ProgressivePdfLoader({ url, chunkSize });
        try {
          await loader.init();
          bytes = await loader.materializeAll(1);
        } catch (error) {
          if (!(error instanceof VellumError)) throw error;
          return { error: error.code, hasFullDocument: loader.getFullFallbackBytes() !== null };
        } finally {
          loader.clear();
        }
      }

      const contents = new TextDecoder().decode(bytes);
      const client = new PdfWorkerClient();
      try {
        await client.init(new URL("/vellum-assets/wasm", location.href).href);
        const { pageCount } = await client.open(bytes, "edition.pdf");
        const pages: string[] = [];
        for (let index = 0; index < pageCount; index++) {
          pages.push((await client.getPageText(index)).fullText);
        }
        return { contents, pages };
      } finally {
        client.dispose();
      }
    },
    { api: `/@fs/${core}`, mode, url, chunkSize },
  );
}

function expectedRequests(mode: Loader, scenario: VersionScenario, chunkSize: number) {
  const head = { method: "HEAD", range: null, ifRange: null, status: 200, version: "A" };
  const full = { method: "GET", range: null, ifRange: null, status: 200, version: "B" };
  if (scenario === "weak" || scenario === "missing") return [head, full];

  const ifRange = scenario === "changed-date" ? "Wed, 21 Oct 2015 07:28:00 GMT" : '"edition-A"';
  const lastByte = buildVersionPdf("A").length - 1;
  const first = {
    method: "GET",
    range: `bytes=0-${chunkSize - 1}`,
    ifRange,
    status: 206,
    version: "A",
  };
  const second = {
    method: "GET",
    range: `bytes=${chunkSize}-${lastByte}`,
    ifRange,
    status: scenario === "changed-200" ? 200 : 206,
    version: scenario === "strong" ? "A" : "B",
  };
  // The document resolver restarts with an unconditional GET. The progressive
  // loader accepts a complete 200 directly and rejects inconsistent 206s.
  return mode === "resolveDocumentSource" && scenario !== "strong"
    ? [head, first, second, full]
    : [head, first, second];
}

const scenarios: VersionScenario[] = [
  "strong",
  "changed-200",
  "changed-etag",
  "changed-date",
  "missing",
  "weak",
];

for (const mode of loaders) {
  for (const scenario of scenarios) {
    test(`${mode} keeps PDF editions separate (${scenario}, #1201)`, async ({ page }) => {
      await page.goto("/");
      const { requests, url, chunkSize } = await routeVersionPdf(page, scenario);
      const result = await loadVersion(page, mode, url, chunkSize);
      expect(requests).toEqual(expectedRequests(mode, scenario, chunkSize));
      if (
        mode === "ProgressivePdfLoader" &&
        (scenario === "changed-date" || scenario === "changed-etag")
      ) {
        expect(result).toEqual({ error: "FETCH_FAILED", hasFullDocument: false });
        return;
      }

      const edition = scenario === "strong" ? "A" : "B";
      expect(result.contents).toBe(buildVersionPdf(edition).toString("ascii"));
      expect(result.pages).toHaveLength(2);
      expect(result.pages?.[0]).toContain("Project plan");
      expect(result.pages?.[1]).toContain("Delivery schedule");
      for (const text of result.pages ?? []) expect(text).toContain(`Edition ${edition}`);
    });
  }
}
