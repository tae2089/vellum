import path from "node:path";
import { expect, test } from "@playwright/test";
import { LOCAL_CHUNK_STREAM_THRESHOLD_BYTES } from "../../packages/core/src/local-file-chunk-reader.js";
import { RANDOM_ACCESS_HEADER_BYTES } from "../../packages/core/src/random-access-source.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { replaceDocument } from "./replace-document";

const sample = path.resolve("tests/fixtures/korean-sample.pdf");
const pdf = buildTextPdf(1).toString("ascii");
const largePadding = LOCAL_CHUNK_STREAM_THRESHOLD_BYTES;

for (const kind of ["File", "Blob"] as const) {
  // A large PDF is read in two steps: its header here, then the rest inside the Worker.
  for (const [stage, padding, heldRead, readSize] of [
    ["whole file", 0, true, pdf.length],
    ["large file header", largePadding, true, RANDOM_ACCESS_HEADER_BYTES],
    ["large file in the Worker", largePadding, false, RANDOM_ACCESS_HEADER_BYTES],
  ] as const) {
    test(`cancelling a pending ${kind} read discards its late result (${stage})`, async ({
      page,
    }) => {
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.name));
      await page.goto("/");
      const viewer = page.locator("vellum-viewer");
      const report = await viewer.evaluateHandle(
        async (el, { kind, pdf, padding, heldRead }) => {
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
              reads.push(blob.size);
              if (!heldRead) return read();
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

          // Cancel once the viewer has handed the whole file to its Worker.
          const post = Worker.prototype.postMessage;
          if (!heldRead) {
            Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
              Reflect.apply(post, this, args);
              if (!Object.values(args[0] as object).includes(source)) return;
              pending = Promise.resolve(new ArrayBuffer(0));
              started();
            };
          }

          const load = host.loadDocument(source, {
            signal,
            onProgress: ({ loaded, ratio }) => {
              if (signal.aborted) afterAbort.push("progress");
              if (ratio === 1) afterAbort.push("complete");
              progress.push(loaded);
            },
          });
          await Promise.race([inFlight, load]);
          Worker.prototype.postMessage = post;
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
        { kind, pdf, padding, heldRead },
      );
      try {
        const expected = {
          loads: [],
          errors: ["DOCUMENT_OPEN_FAILED"],
          reads: [readSize],
          progress: [],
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
