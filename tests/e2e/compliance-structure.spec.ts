import path from "node:path";
import { expect, test } from "@playwright/test";
import type { PdfComplianceReport } from "../../packages/core/src/index.js";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
const fixtures = `/@fs/${path.resolve("tests/fixtures").replaceAll(path.sep, "/")}`;

for (const variant of ["classic", "attribute", "compressed", "missing"] as const) {
  test(`PDF/UA structure and figure checks agree in the SDK and Worker: ${variant} (#1442)`, async ({
    page,
  }) => {
    await page.goto("/");
    const summaries = await page.evaluate(
      async ({ apiUrl, fixtures, variant }) => {
        const api: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
        const response = await fetch(`${fixtures}/structure-${variant}.pdf`);
        if (!response.ok) throw new Error("Structure fixture unavailable");
        const input = new Uint8Array(await response.arrayBuffer());
        const compressed = variant === "compressed" || variant === "missing";
        const missing = variant === "missing";

        // Inspect the original fixture independently of the SDK and PDFium's re-serialization.
        // Each source byte maps to one code unit, keeping the stream offsets exact.
        const decoder = new TextDecoder("latin1");
        const raw = decoder.decode(input);
        async function objectStreams() {
          const headers = raw.matchAll(/<<[^<>]*\/Type\s*\/ObjStm\b[^<>]*>>\s*stream\r?\n/g);
          const decoded: string[] = [];
          for (const header of headers) {
            const length = Number(/\/Length\s+(\d+)\b/.exec(header[0])?.[1]);
            if (!length || !/\/Filter\s*\/FlateDecode\b/.test(header[0])) {
              throw new Error("Expected a Flate object stream with a direct length");
            }
            const start = header.index + header[0].length;
            const payload = new Blob([input.slice(start, start + length)]);
            const stream = payload.stream().pipeThrough(new DecompressionStream("deflate"));
            decoded.push(decoder.decode(await new Response(stream).arrayBuffer()));
          }
          return decoded;
        }

        function readStructure(decoded: string[]) {
          const signals = [
            /\/Type\s*\/Catalog\b/,
            /\/MarkInfo\b/,
            /\/StructTreeRoot\b/,
            /\/Lang\b/,
            /\/S\s*\/Figure\b/,
          ];
          const hasStreams = decoded.length > 0;
          if (compressed !== hasStreams || (compressed && signals.some((s) => s.test(raw)))) {
            throw new Error("Unexpected storage of the catalog or structure elements");
          }
          const structure = compressed ? decoded.join("\n") : raw;
          if (!signals.every((s) => s.test(structure))) {
            throw new Error("Unexpected PDF/UA fixture signals");
          }
          return structure;
        }

        function checkTagOrder(structure: string) {
          const alt = structure.search(/\/Alt\b/);
          const child = structure.search(/\/K\s*<<[^<>]*\/Type\s*\/MCR\b[^<>]*>>/);
          const attributes = structure.search(/\/A\s*<<[^<>]*>>/);
          const lacksAlt = alt < 0;
          if (lacksAlt !== missing) throw new Error("Unexpected figure alternative");
          // Classic samples preserve insertion order. The compressed ones sort dictionary keys.
          if (
            (variant === "classic" && !(child >= 0 && child < alt)) ||
            (variant === "attribute" && !(attributes >= 0 && attributes < alt)) ||
            (compressed && (child < 0 || attributes < 0))
          ) {
            throw new Error("Unexpected nested structure element dictionaries");
          }
        }

        // Keep raw reports, issue descriptions, tag counts and document bytes inside the browser.
        function inspect(report: PdfComplianceReport, stage: string) {
          if (!report.hasStructTreeRoot || !report.isMarked || !report.hasDocumentLang) {
            throw new Error(`${stage} did not recognize the catalog structure`);
          }
          if (report.figureCount !== 1 || report.figureMissingAltCount !== Number(missing)) {
            throw new Error(`${stage} returned incorrect figure counts`);
          }
          if (report.isPdfuaCompliant !== !missing) {
            throw new Error(`${stage} returned an incorrect legacy PDF/UA flag`);
          }
          const issues = report.issues.filter((issue) => issue.profile === "pdf-ua");
          if (
            issues.length !== Number(missing) ||
            (missing && issues[0].code !== "PDFUA_FIGURE_MISSING_ALT")
          ) {
            throw new Error(`${stage} returned unexpected PDF/UA findings`);
          }
          const summary = api.summarizePdfCompliance(report);
          const codes = [
            "PDFUA_STRUCTURE",
            "PDFUA_MARKED",
            "PDFUA_LANGUAGE",
            "PDFUA_FIGURE_ALT",
          ] as const;
          return {
            pdfua: summary.pdfua,
            checks: codes.map((code) => [
              code,
              summary.checks.find((check) => check.code === code)?.status,
            ]),
          };
        }

        checkTagOrder(readStructure(await objectStreams()));
        const ts = inspect(api.validatePdfCompliance(input), "TypeScript");
        const worker = new api.PdfWorkerClient();
        try {
          await worker.init(new URL("/vellum-assets/wasm", location.href).href);
          await worker.open(input, "sample.pdf");
          return { ts, worker: inspect(await worker.validateCompliance(), "Worker") };
        } finally {
          worker.dispose();
        }
      },
      { apiUrl, fixtures, variant },
    );

    const expected = variant === "missing" ? "fail" : "pass";
    expect(summaries.ts).toEqual({
      pdfua: expected,
      checks: [
        ["PDFUA_STRUCTURE", "pass"],
        ["PDFUA_MARKED", "pass"],
        ["PDFUA_LANGUAGE", "pass"],
        ["PDFUA_FIGURE_ALT", expected],
      ],
    });
    expect(summaries.worker).toEqual(summaries.ts);
  });
}
