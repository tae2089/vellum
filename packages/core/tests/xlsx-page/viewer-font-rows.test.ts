import { expect, test, vi } from "vitest";
import { XlsxDocumentAdapter } from "../../src/adapters/xlsx/xlsx-adapter.js";
import { WebFontLoader } from "../../src/fonts/font-loader.js";
import { viewerFontWorkbook, wideFont } from "./viewer-font-fixture.js";

vi.mock("../../src/adapters/xlsx/xlsx-cell/row-measure.js", () => ({
  measureForRows: (text: string, { font }: { font: string }) =>
    text.length * (font.includes("Wide Test") ? 11 : 3),
}));

test("the XLSX adapter applies its viewer font before layout and preserves explicitly thin rows #3481", async () => {
  const loader = new WebFontLoader();
  vi.spyOn(loader, "loadFontsForDocument").mockResolvedValue({
    familyMap: new Map([["sans-serif", wideFont]]),
    loadedAssets: [],
  });
  const source = { bytes: viewerFontWorkbook(), fileName: "wrap.xlsx", mimeType: "" };
  const adapter = new XlsxDocumentAdapter(loader);
  await adapter.load(source, {});
  const plain = await adapter.getPageText(0);
  await adapter.load(source, { customFontUrl: "/test-fonts" });
  const mapped = await adapter.getPageText(0);
  const height = (page: typeof mapped, row: number) =>
    (page.spans.find(({ cell }) => cell?.row === row)?.rect.height ?? 0) * page.pageHeight;
  expect(height(plain, 0)).toBeGreaterThan(0);
  expect(height(mapped, 0)).toBeGreaterThan(height(plain, 0) + 15);
  expect(height(mapped, 1)).toBeCloseTo(height(plain, 1));
  expect(height(mapped, 2)).toBeCloseTo(height(plain, 2));
  expect(
    mapped.selectionSpans?.filter(({ cell }) => cell?.row === 0).map(({ text }) => text.trim()),
  ).toEqual(["iiii", "iiiii", "iiiii"]);
  adapter.dispose();
});
