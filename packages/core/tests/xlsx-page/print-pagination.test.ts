import { expect, test } from "vitest";
import { resolvePrintPageIndices } from "../../../ui/src/controllers/print-plan.js";
import { buildPrintDocumentHtml } from "../../../ui/src/controllers/print-renderer.js";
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

const printMargins = '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75"/>';

async function printArea(colCount: number, tail: string) {
  const { adapter, info } = await open(10, tail, colCount);
  const first = info.printPages?.[0];
  if (!first) throw new Error("Missing sheet print page");
  const { canvas } = visibleCanvas();
  const areas: PrintPageArea[] = [];
  await adapter.renderPage(first.sourcePageIndex, canvas, {
    scale: 1,
    print: { printPageIndex: first.pageIndex, onPageArea: (area) => areas.push(area) },
  });
  const area = areas[0];
  if (!area?.clip) throw new Error("Missing print area");
  return { area, clip: area.clip, info };
}

test("XLSX print scale changes content, not paper, and page margins use inches #2950", async () => {
  const base = await printArea(4, '<pageSetup paperSize="1" orientation="portrait"/>');
  const settings = `${printMargins}<pageSetup paperSize="1" scale="50" orientation="portrait"/>`;
  const scaled = await printArea(4, settings);
  expect(scaled.info.printPages).toEqual(base.info.printPages);
  const stock = scaled.info.printPages?.[0]?.paperSize;
  expect(stock).toBe("letter");
  expect(
    buildPrintDocumentHtml(["blob:paper"], "data.xlsx", ["portrait"], true, [stock]),
  ).toContain("@page stock-letter-portrait { size: letter portrait");
  expect(scaled.area.width / base.area.width).toBeCloseTo(0.5, 5);
  expect(scaled.clip.x).toBeGreaterThanOrEqual(0.7 * 96);
  expect(scaled.clip.x).toBeLessThan(0.7 * 96 + 2);
  expect(scaled.clip.y).toBeGreaterThanOrEqual(0.75 * 96);
  expect(scaled.clip.y).toBeLessThan(0.75 * 96 + 2);
  expect(scaled.clip.y + scaled.clip.height).toBeLessThanOrEqual(1056 - 0.75 * 96 + 0.5);
  const wide = await printArea(20, settings);
  expect(wide.info.printPages?.length).toBeGreaterThan(1);
  expect(wide.area.width / wide.info.pages[0].width).toBeCloseTo(0.5, 5);
});

test.each([
  [1, "letter", 215.9, 279.4],
  [5, "legal", 215.9, 355.6],
  [8, "a3", 297, 420],
  [9, "a4", 210, 297],
  [11, "a5", 148, 210],
  [13, "jis-b5", 182, 257],
])(
  "XLSX stock %s controls paper geometry and not screen geometry #2946",
  async (code, stock, w, h) => {
    const base = await open(10);
    const { info } = await open(10, `<pageSetup paperSize="${code}" orientation="landscape"/>`);
    const page = info.printPages?.[0];
    expect(info.pages).toEqual(base.info.pages);
    expect(page?.paperSize).toBe(stock);
    expect(page?.width).toBeCloseTo((h * 96) / 25.4, 0);
    expect(page?.height).toBeCloseTo((w * 96) / 25.4, 0);
  },
);

test("unspecified XLSX stock stays at printer default and fit-to-page ignores the stored scale #2946", async () => {
  const fit =
    '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><pageSetup orientation="portrait" paperSize="999" scale="10" fitToWidth="1" fitToHeight="1"/>';
  const base = await open(300, '<pageSetup orientation="portrait"/>');
  const { info } = await open(300, fit);
  expect(info.printPages).toEqual(base.info.printPages);
  expect(info.printPages?.length).toBeGreaterThan(1);
  expect(info.printPages?.[0]?.paperSize).toBeUndefined();
});

test("XLSX warns only about header pictures, since header text is printed #3399", async () => {
  const { info } = await open(
    10,
    "<headerFooter><oddHeader>&amp;CMonthly report</oddHeader><oddFooter>&amp;P / &amp;N</oddFooter></headerFooter>",
  );
  expect(info.warnings ?? []).toHaveLength(0);
  const { info: picture } = await open(
    10,
    "<headerFooter><oddHeader>&amp;L&amp;G</oddHeader></headerFooter>",
  );
  expect(picture.warnings).toEqual(["Pictures in XLSX print headers and footers are not printed."]);
});

test("re-rendering a long XLSX page does not append a warning per zoom value #2949", async () => {
  const { adapter, info } = await open(300);
  const { canvas } = visibleCanvas();
  for (const scale of [1.3, 1.5, 2, 1.3]) {
    await adapter.renderPage(0, canvas, { scale, devicePixelRatio: 1 });
  }
  const warning = "XLSX rendering resolution was reduced to stay within the canvas size limit.";
  expect(info.warnings?.filter((w) => /render|canvas/i.test(w))).toEqual([warning]);
  const bytes = fixtureWorkbookBytes([
    { name: "Next sheet", rows: Array.from({ length: 300 }, () => [1]) },
  ]);
  const next = await adapter.load({ bytes, fileName: "next.xlsx", mimeType: "" }, {});
  expect(next.warnings ?? []).not.toContain(warning);
  await adapter.renderPage(0, canvas, { scale: 2, devicePixelRatio: 1 });
  expect(next.warnings?.filter((w) => /render|canvas/i.test(w))).toEqual([warning]);
});
