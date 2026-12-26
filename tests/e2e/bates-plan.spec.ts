import path from "node:path";
import { expect, test } from "@playwright/test";
import type { BatesNumberPlan } from "../../packages/core/src/index.js";
import { markerPdf, sourceA, sourceB } from "./page-marker-fixture";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;

function at(documentNumber: number, pageNumber: number) {
  return { documentNumber, pageNumber };
}

test("Bates plans follow stamp activation and compare complete labels in first-seen order (#1115)", async ({
  page,
}) => {
  await page.goto("/");
  const result = await page.evaluate(
    async ({ apiUrl, source }) => {
      const {
        applyHeadersFootersAndBates,
        findDuplicateBatesNumbers: find,
      }: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
      const controls: BatesNumberPlan[] = [
        { pageCount: 1 },
        { pageCount: 1, options: {} },
        { pageCount: 1, options: { headerLeft: "Page {page} of {total}" } },
        { pageCount: 1, options: { footerRight: "{bates}" } },
        { pageCount: 1, options: { digits: 6 } },
      ];
      const onePage = new Uint8Array(source);
      const series = { prefix: "ST-", digits: 3, startNumber: 7 };
      const first = { pageCount: 3, options: series };
      const sameNumber = [
        { ...series, prefix: "st-" },
        { ...series, suffix: "-R" },
        { ...series, digits: 4 },
      ];
      const firstSeen = ["Z-", "A-", "A-", "Z-"].map((prefix) => ({
        pageCount: 1,
        options: { prefix, digits: 2 },
      }));
      return {
        controls: find(controls),
        labels: controls.map(
          ({ options }) => applyHeadersFootersAndBates(onePage, options).batesLabels,
        ),
        continuous: find([first, { pageCount: 2, options: { ...series, startNumber: 10 } }]),
        distinct: find([first, ...sameNumber.map((options) => ({ pageCount: 3, options }))]),
        // A-01 becomes a duplicate before Z-01, but Z-01 appeared first.
        firstSeen: find(firstSeen),
        // The formatter clamps negative page numbers to zero.
        repeated: find([
          { pageCount: 3, options: { startNumber: -1, digits: 2 } },
          { pageCount: 1, options: { startNumber: 0, digits: 2 } },
        ]),
      };
    },
    { apiUrl, source: Array.from(markerPdf([sourceA[0]])) },
  );

  expect(result.labels).toEqual([[], [], [], ["000001"], ["000001"]]);
  expect(result.controls).toEqual([{ label: "000001", locations: [at(4, 1), at(5, 1)] }]);
  expect(result.continuous).toEqual([]);
  expect(result.distinct).toEqual([]);
  expect(result.firstSeen).toEqual([
    { label: "Z-01", locations: [at(1, 1), at(4, 1)] },
    { label: "A-01", locations: [at(2, 1), at(3, 1)] },
  ]);
  expect(result.repeated).toEqual([{ label: "00", locations: [at(1, 1), at(1, 2), at(2, 1)] }]);
});

test("the predicted conflicts match the page labels in both saved PDFs after a Worker reopen (#1115)", async ({
  page,
}) => {
  const plans: BatesNumberPlan[] = [
    { pageCount: sourceA.length, options: { prefix: "ST-", digits: 3, startNumber: 7 } },
    {
      pageCount: sourceB.length,
      // The literal zero in this prefix produces the same final labels with fewer digits.
      options: { prefix: "ST-0", digits: 2, startNumber: 8, footerRight: "{bates}" },
    },
  ];
  const inputs = [sourceA, sourceB].map((pages) => ({
    bytes: Array.from(markerPdf(pages)),
    markers: pages.map(({ marker }) => marker),
  }));
  await page.goto("/");
  const result = await page.evaluate(
    async ({ apiUrl, inputs, plans }) => {
      const {
        applyHeadersFootersAndBates,
        findDuplicateBatesNumbers,
        formatBatesNumber,
        PdfWorkerClient,
      }: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
      const duplicates = findDuplicateBatesNumbers(plans);
      const client = new PdfWorkerClient();
      const documents = [];
      try {
        await client.init(new URL("/vellum-assets/wasm", location.href).href);
        for (const [i, { pageCount, options }] of plans.entries()) {
          const { bytes, markers } = inputs[i];
          const formatted = Array.from({ length: pageCount }, (_, p) =>
            formatBatesNumber(p, options),
          );
          const stamped = applyHeadersFootersAndBates(new Uint8Array(bytes), options);
          await client.open(stamped.bytes, "stamped.pdf");
          const saved = await client.saveDocument();
          await client.close();
          const { pages } = await client.open(saved, "saved.pdf");
          const printed = [];
          for (const { pageIndex } of pages) {
            const texts = (await client.getTextObjects(pageIndex)).map(({ text }) => text);
            const label = texts.filter((text) => text !== markers[pageIndex]);
            if (texts.length !== 2 || label.length !== 1) {
              throw new Error("Expected the original page marker and one Bates number");
            }
            printed.push(label[0]);
          }
          await client.close();
          documents.push({
            formatted,
            labels: stamped.batesLabels,
            printed,
            warnings: stamped.warnings,
          });
        }
        return { duplicates, documents };
      } finally {
        client.dispose();
      }
    },
    { apiUrl, inputs, plans },
  );

  const first = ["ST-007", "ST-008", "ST-009"];
  const second = ["ST-008", "ST-009"];
  expect(result.documents).toEqual(
    [first, second].map((labels) => ({ formatted: labels, labels, printed: labels, warnings: [] })),
  );
  expect(result.duplicates).toEqual([
    { label: "ST-008", locations: [at(1, 2), at(2, 1)] },
    { label: "ST-009", locations: [at(1, 3), at(2, 2)] },
  ]);
});
