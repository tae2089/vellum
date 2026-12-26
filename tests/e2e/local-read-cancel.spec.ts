import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  DEFAULT_LOCAL_CHUNK_SIZE,
  LOCAL_CHUNK_STREAM_THRESHOLD_BYTES,
} from "../../packages/core/src/local-file-chunk-reader.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { replaceDocument } from "./replace-document";

const sample = path.resolve("tests/fixtures/korean-sample.pdf");
const pdf = buildTextPdf(1).toString("ascii");
const chunk = DEFAULT_LOCAL_CHUNK_SIZE;
const padding = LOCAL_CHUNK_STREAM_THRESHOLD_BYTES;
const chunks = Math.ceil((padding + pdf.length) / chunk);

for (const kind of ["File", "Blob"] as const) {
  for (const [stage, stopAt] of [
    ["whole file", 1],
    ["middle chunk", 2],
    ["last chunk", chunks],
  ] as const) {
    test(`cancelling a pending ${kind} read discards its late result (${stage})`, async ({
      page,
    }) => {
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.name));
      await page.goto("/");
      const viewer = page.locator("vellum-viewer");
      const report = await viewer.evaluateHandle(
        async (el, { kind, pdf, padding, stopAt }) => {
          const host = el as VellumViewerElement;
          const controller = new AbortController();
          const { signal } = controller;
          const loads: number[] = [];
          const errors: string[] = [];
          const reads: number[] = [];
          const progress: number[] = [];
          const afterAbort: string[] = [];
          host.addEventListener("document-load", (e) =>
            loads.push((e as CustomEvent).detail.pageCount),
          );
          host.addEventListener("viewer-error", (e) => errors.push((e as CustomEvent).detail.code));

          // Whitespace here keeps the PDF's xref and object offsets valid.
          const marker = pdf.lastIndexOf("startxref");
          const parts = [pdf.slice(0, marker), " ".repeat(padding), pdf.slice(marker)];
          const options = { type: "application/pdf" };
          const source =
            kind === "File" ? new File(parts, "cancel.pdf", options) : new Blob(parts, options);
          let started!: () => void;
          let release!: () => void;
          const inFlight = new Promise<void>((resolve) => {
            started = resolve;
          });
          const gate = new Promise<void>((resolve) => {
            release = resolve;
          });
          let pending: Promise<ArrayBuffer> | undefined;

          // Instrument only this source and the actual slices requested by the viewer.
          function observe(blob: Blob) {
            const read = blob.arrayBuffer.bind(blob);
            blob.arrayBuffer = () => {
              if (signal.aborted) afterAbort.push("read");
              if (reads.push(blob.size) !== stopAt) return read();
              const bytes = read();
              pending = gate.then(() => bytes);
              started();
              return pending;
            };
          }
          observe(source);
          const slice = source.slice.bind(source);
          source.slice = (...args) => {
            const part = slice(...args);
            observe(part);
            return part;
          };

          const load = host.loadDocument(source, {
            signal,
            onProgress: ({ loaded, ratio }) => {
              if (signal.aborted) afterAbort.push("progress");
              if (ratio === 1) afterAbort.push("complete");
              progress.push(loaded);
            },
          });
          await Promise.race([inFlight, load]);
          if (!pending) throw new Error("The document finished before the target read started");
          controller.abort();
          release();
          await Promise.all([pending, load]);
          const { loading, loaded, loadProgress, errorCode } = host.getEngine().getState();
          return {
            loads,
            errors,
            reads,
            progress,
            afterAbort,
            loading,
            loaded,
            loadProgress,
            errorCode,
          };
        },
        { kind, pdf, padding: stopAt === 1 ? 0 : padding, stopAt },
      );
      try {
        const size = pdf.length + (stopAt === 1 ? 0 : padding);
        const expected = {
          loads: [],
          errors: ["DOCUMENT_OPEN_FAILED"],
          reads: Array.from({ length: stopAt }, (_, i) => Math.min(chunk, size - i * chunk)),
          progress: Array.from({ length: stopAt - 1 }, (_, i) => (i + 1) * chunk),
          afterAbort: [],
          loading: false,
          loaded: false,
          loadProgress: null,
          errorCode: "DOCUMENT_OPEN_FAILED",
        };
        expect(await report.jsonValue()).toEqual(expected);
        await expect(viewer.locator(".error-banner")).toContainText("File reading was cancelled.");
        await viewer.evaluate((el) => {
          (el as VellumViewerElement).locale = "ko";
        });
        await expect(viewer.locator(".error-banner")).toContainText("파일 읽기를 취소했습니다.");
        await replaceDocument(viewer, sample);
        await expect(viewer.locator(".page-input + span")).toHaveText("/ 2");
        const first = viewer.locator('.page-slot[data-page="0"]');
        await expect(first.locator("canvas")).toBeInViewport();
        await expect(first.locator(".text-layer")).toContainText("Vellum 한글 PDF");
        await expect(viewer.locator(".error-banner")).toHaveCount(0);
        expect(await report.jsonValue()).toEqual({ ...expected, loads: [2] });
        expect(pageErrors).toEqual([]);
      } finally {
        await report.dispose();
      }
    });
  }
}
