import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "@playwright/test";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import type { HistoryScenario } from "./annotation-history-replay";

// A failed comparison must not attach the PDF, notes, XML, or Worker messages.
test.use({ trace: "off", screenshot: "off", video: "off" });

const url = (file: string) => `/@fs/${path.resolve(file).replaceAll(path.sep, "/")}`;
const scenarioName = "thread-page-history";

test("replays the shared annotation history through the PDF Worker (#1299)", async ({ page }) => {
  const workers: string[] = [];
  page.on("worker", (worker) => workers.push(new URL(worker.url()).pathname));
  await page.goto("/");
  const result = await (async () => {
    const bytes = await readFile("packages/core/assets/wasm/vellum_core.wasm");
    const digest = createHash("sha256").update(bytes).digest("hex");
    const fixture: HistoryScenario = JSON.parse(
      await readFile("tests/fixtures/annotation-history.json", "utf8"),
    );
    if (
      fixture.scenario !== scenarioName ||
      fixture.steps.length !== 17 ||
      fixture.epsilon !== 1e-5
    ) {
      return { step: 0, fields: ["fixture"] };
    }
    return page.evaluate(
      async ({ apiUrl, replayUrl, digest, fixture, pdf }) => {
        const api: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
        const replay: typeof import("./annotation-history-replay") = await import(replayUrl);
        const client = new api.PdfWorkerClient();
        const step = 0;
        try {
          // The loader compiles the checked bytes. The engine version is read
          // from the Rust module's _vellum_rs_version export inside the Worker.
          const version = await client.init(
            new URL("/vellum-assets/wasm", location.href).href,
            undefined,
            { "vellum_core.wasm": digest },
          );
          if (!/^\d+\.\d+\.\d+\+pdfium-wasm\(.+\)$/.test(version)) {
            return { step, fields: ["wasm"] };
          }
          const doc = await client.open(Uint8Array.from(pdf), "history.pdf");
          if (
            doc.pages.length !== fixture.pageCount ||
            doc.pages.some(({ width, height }) => width !== 612 || height !== 792)
          ) {
            return { step, fields: ["pages"] };
          }
          return await replay.runHistory(client, fixture);
        } catch {
          return { step, fields: ["operation"] };
        } finally {
          client.dispose();
        }
      },
      {
        apiUrl: url("packages/core/dist/index.js"),
        replayUrl: url("tests/e2e/annotation-history-replay.ts"),
        digest,
        fixture,
        pdf: Array.from(buildTextPdf(fixture.pageCount)),
      },
    );
  })().catch(() => ({ step: 0, fields: ["setup"] }));
  if (result.fields.length) {
    throw new Error(`${scenarioName} step ${result.step} ${result.fields.join(",")}`);
  }
  if (!workers.some((name) => name.endsWith("/pdf-worker.js"))) {
    throw new Error(`${scenarioName} step 0 worker`);
  }
});
