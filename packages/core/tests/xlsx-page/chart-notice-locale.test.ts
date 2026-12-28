import { expect, test } from "vitest";
import { XlsxDocumentAdapter } from "../../src/adapters/xlsx/xlsx-adapter.js";
import { visibleCanvas } from "../xlsx-workbook-fixture.js";
import { chartSheetTitle, chartSheetWorkbook } from "./chart-sheet-fixture.js";

test("both embedded XLSX charts and chart sheets use RenderOptions.locale #3386", async () => {
  const adapter = new XlsxDocumentAdapter();
  await adapter.load(
    { bytes: chartSheetWorkbook(undefined, true), fileName: "locale.xlsx", mimeType: "" },
    {},
  );
  for (const index of [0, 1]) {
    const english = visibleCanvas();
    const korean = visibleCanvas();
    await adapter.renderPage(index, english.canvas, { scale: 1, devicePixelRatio: 1 });
    await adapter.renderPage(index, korean.canvas, { scale: 1, devicePixelRatio: 1, locale: "ko" });
    const texts = (state: typeof english) =>
      state.seen.flatMap((op) => (op.kind === "text" ? [op.text] : []));
    expect(texts(english)).toContain("Unsupported chart series: radarChart");
    expect(texts(korean)).toContain("지원하지 않는 차트 계열: 방사형");
    expect(texts(korean)).toContain(chartSheetTitle);
  }
});
