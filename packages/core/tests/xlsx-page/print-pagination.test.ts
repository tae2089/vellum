import { expect, test } from "vitest";
import { resolvePrintPageIndices } from "../../../ui/src/controllers/print-plan.js";
import { XlsxDocumentAdapter } from "../../src/adapters/xlsx/xlsx-adapter.js";
import type { PrintPageArea } from "../../src/render-options.js";
import { fixtureWorkbookBytes, visibleCanvas } from "../xlsx-workbook-fixture.js";

async function open(rowCount: number, tail = "", colCount = 1) {
  const rows = Array.from({ length: rowCount }, (_, r) =>
    Array.from({ length: colCount }, () => `Row ${r + 1}`),
  );
  const adapter = new XlsxDocumentAdapter();
  const bytes = fixtureWorkbookBytes([{ name: "Data", rows, tail }]);
  const info = await adapter.load({ bytes, fileName: "data.xlsx", mimeType: "" }, {});
  return { adapter, info };
}

test("long sheets have separately measured paper pages without changing screen ranges #2946", async () => {
  const { adapter, info } = await open(440);
  const pages = info.printPages ?? [];
  expect(info.pageCount).toBe(2);
  expect(pages.filter((p) => p.sourcePageIndex === 0).length).toBeGreaterThan(1);
  const first = pages[0];
  const last = pages.at(-1);
  if (!first || !last) throw new Error("No paper pages");
  expect(last.sourcePageIndex).toBe(1);
  expect(resolvePrintPageIndices(info.pageCount, [1], pages)).toEqual(
    pages.filter((p) => p.sourcePageIndex === 1).map((p) => p.pageIndex),
  );
  expect(resolvePrintPageIndices(info.pageCount, [1, 1], pages)).toEqual(
    resolvePrintPageIndices(info.pageCount, [1], pages),
  );
  const { canvas, seen } = visibleCanvas();
  const print = { printPageIndex: first.pageIndex };
  await adapter.renderPage(first.sourcePageIndex, canvas, { scale: 2, print });
  expect(canvas.height).toBe(first.height * 2);
  expect(seen.some((op) => op.kind === "text" && op.text === "Row 1")).toBe(true);
  expect(seen.some((op) => op.kind === "text" && op.text === "Row 399")).toBe(false);
  expect((await adapter.getPageText(0)).fullText).toContain("Row 400");
});

test("an annotation on the source page maps into just its own paper slice #2946", async () => {
  const { adapter, info } = await open(120);
  const span = (await adapter.getPageText(0)).spans.find((s) => s.text === "Row 60");
  if (!span || !info.printPages) throw new Error("Missing source or paper pages");
  for (const rotation of [0, 90] as const) {
    let visible = 0;
    for (const page of info.printPages) {
      const { canvas } = visibleCanvas();
      const areas: PrintPageArea[] = [];
      await adapter.renderPage(0, canvas, {
        scale: 1,
        rotation,
        print: { printPageIndex: page.pageIndex, onPageArea: (area) => areas.push(area) },
      });
      const area = areas[0];
      if (!area?.clip) throw new Error("Missing projected annotation clip");
      const { left, width, top, height } = span.rect;
      const [u, v] = [left + width / 2, top + height / 2];
      const x = area.x + (rotation === 90 ? 1 - v : u) * area.width;
      const y = area.y + (rotation === 90 ? u : v) * area.height;
      const clip = area.clip;
      if (x > clip.x && x < clip.x + clip.width && y > clip.y && y < clip.y + clip.height) {
        expect(x).toBeGreaterThan(0);
        expect(y).toBeGreaterThan(0);
        expect(x).toBeLessThan(canvas.width);
        expect(y).toBeLessThan(canvas.height);
        visible++;
      }
    }
    expect(visible).toBe(1);
  }
});

test("XLSX print orientation overrides proportions and ignores saved custom views #2947", async () => {
  const customView =
    '<customSheetViews><customSheetView guid="{0}"><pageSetup orientation="landscape"/></customSheetView></customSheetViews>';
  const { info: narrow } = await open(45, '<pageSetup orientation="landscape"/>');
  const { info: wide } = await open(6, `${customView}<pageSetup orientation="portrait"/>`, 20);
  expect(narrow.printPages?.length).toBeGreaterThan(1);
  expect(narrow.printPages?.every((page) => page.width > page.height)).toBe(true);
  expect(wide.printPages?.every((page) => page.width < page.height)).toBe(true);
});
