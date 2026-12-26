import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { ReplaceTextObjectOptions } from "../../packages/core/src/index.js";
import { buildTextCoveragePdf } from "./text-object-coverage-fixture";

const core = path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/");

async function replaceAndReopen(
  page: Page,
  text: string,
  options?: ReplaceTextObjectOptions,
  font: "Helvetica" | "Symbol" = "Helvetica",
) {
  await page.goto("/");
  return page.evaluate(
    async ({ url, source, text, options }) => {
      const { PdfWorkerClient }: typeof import("../../packages/core/src/index.js") = await import(
        url
      );
      const client = new PdfWorkerClient();
      try {
        await client.init(new URL("/vellum-assets/wasm", location.href).href);
        await client.open(new TextEncoder().encode(source), "sample.pdf");
        const read = async () => {
          const objects = await client.getTextObjects(0);
          const { fullText } = await client.getPageText(0);
          const pixels = await client.render(0, 720, 240, 0);
          return { objects, fullText, pixels };
        };
        const before = await read();
        const result = await client.replaceTextObject(0, 0, text, options);
        const edited = await read();
        const bytes = await client.saveDocument();
        await client.close();
        const { pageCount } = await client.open(bytes, "reopened.pdf");
        const reopened = await read();

        function describe({ objects, fullText, pixels }: typeof before) {
          // The only marks are the teal letters. Count solid interiors, ignoring antialiasing.
          let teal = 0;
          let black = 0;
          let changed = 0;
          for (let index = 0; index < pixels.length; index += 4) {
            const r = pixels[index];
            const g = pixels[index + 1];
            const b = pixels[index + 2];
            if (r <= 3 && Math.abs(g - 102) <= 3 && Math.abs(b - 153) <= 3) teal++;
            if (r <= 3 && g <= 3 && b <= 3) black++;
            if (
              r !== before.pixels[index] ||
              g !== before.pixels[index + 1] ||
              b !== before.pixels[index + 2] ||
              pixels[index + 3] !== before.pixels[index + 3]
            )
              changed++;
          }
          return { objects, fullText, teal, black, changed };
        }

        return {
          pageCount,
          result,
          before: describe(before),
          edited: describe(edited),
          reopened: describe(reopened),
        };
      } finally {
        client.dispose();
      }
    },
    { url: `/@fs/${core}`, source: buildTextCoveragePdf(font), text, options },
  );
}

type RoundTrip = Awaited<ReturnType<typeof replaceAndReopen>>;

function expectTealText(snapshot: RoundTrip["before"], expected: string) {
  expect(snapshot.fullText).toBe(expected);
  expect(snapshot.objects).toEqual([
    expect.objectContaining({
      pageIndex: 0,
      objectIndex: 0,
      text: expected,
      fontSize: 42,
      matrix: [1, 0, 0, 1, 28, 44],
    }),
  ]);
  expect(snapshot.teal).toBeGreaterThan(200);
  expect(snapshot.black).toBe(0);
}

function expectPreserved({ result, pageCount, before, edited, reopened }: RoundTrip) {
  expect(result).toEqual({ replaced: false, usedFallbackFont: false, newObjectIndex: -1 });
  expect(pageCount).toBe(1);
  expectTealText(before, "Sample");
  // Compare the full object metadata and every rendered pixel, including after reopening.
  expect(edited).toEqual(before);
  expect(reopened).toEqual(before);
}

function expectEdited(
  { result, pageCount, before, edited, reopened }: RoundTrip,
  text: string,
  usedFallbackFont: boolean,
) {
  expect(result).toEqual({ replaced: true, usedFallbackFont, newObjectIndex: 0 });
  expect(pageCount).toBe(1);
  expect(before.objects).toHaveLength(1);
  expect(before.teal).toBeGreaterThan(200);
  for (const snapshot of [edited, reopened]) {
    expectTealText(snapshot, text);
    expect(snapshot.changed).toBeGreaterThan(200);
  }
}

test("Helvetica either represents café exactly or leaves the entire original intact (#1422)", async ({
  page,
}) => {
  const trial = await replaceAndReopen(page, "café");
  expectTealText(trial.before, "Sample");
  if (trial.result.replaced) {
    expectEdited(trial, "café", trial.result.usedFallbackFont);
  } else {
    expectPreserved(trial);
  }
});

for (const text of ["한글", "Hello 😀"]) {
  test(`unsupported Helvetica text "${text}" preserves the original through save and reopen (#1422)`, async ({
    page,
  }) => {
    expectPreserved(await replaceAndReopen(page, text));
  });
}

test("ordinary ASCII edits use the existing Helvetica font (#1422)", async ({ page }) => {
  const trial = await replaceAndReopen(page, "Updated");
  expectTealText(trial.before, "Sample");
  expectEdited(trial, "Updated", false);
});

test("forced Times-Roman fallback keeps the original ink color and placement (#1422)", async ({
  page,
}) => {
  const trial = await replaceAndReopen(page, "Revised", {
    forceFallbackFont: true,
    fallbackFontName: "Times-Roman",
  });
  expectTealText(trial.before, "Sample");
  expectEdited(trial, "Revised", true);
});

test("ASCII letters unavailable in Symbol automatically use a standard fallback (#1422)", async ({
  page,
}) => {
  const trial = await replaceAndReopen(page, "Updated", undefined, "Symbol");
  expectEdited(trial, "Updated", true);
});
