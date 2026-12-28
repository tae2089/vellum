import { describe, expect, it, vi } from "vitest";
import { renderEnginePageTiles } from "../../src/engine-progressive.js";
import { getMessages } from "../../src/i18n.js";
import { formatOfficeWarning } from "../../src/i18n-warnings-ko.js";

const ko = getMessages("ko").ui;

describe("chart notices in the viewer's language (#3386)", () => {
  it("translates the limit that skipped a chart", () => {
    for (const [reason, expected] of [
      [
        "Chart data point index 1048576 exceeds limit (0..1048575).",
        "차트 데이터 점 인덱스 1048576",
      ],
      ["Chart series point count 20000 exceeds limit (10000).", "계열의 데이터 점 20000개"],
      ["Chart total point count exceeds limit (100000).", "전체 데이터 점"],
      ["Chart series count 300 exceeds limit (255).", "계열 300개"],
    ]) {
      const out = formatOfficeWarning(`Chart skipped (xl/charts/chart1.xml): ${reason}`, ko);
      expect(out).toContain("차트를 건너뛰었습니다(xl/charts/chart1.xml)");
      expect(out).toContain(expected);
      expect(out).not.toContain("exceeds");
    }
  });

  it("keeps a reason it does not know, and the English bundle untouched", () => {
    const warning = "Chart skipped (a.xml): something odd";
    expect(formatOfficeWarning(warning, ko)).toContain("something odd");
    expect(formatOfficeWarning(warning, getMessages("en").ui)).toBeUndefined();
  });

  it("hands the locale to the adapter", async () => {
    const renderPage = vi.fn(async () => {});
    await renderEnginePageTiles(
      { renderPage } as never,
      { zoom: 1, rotation: 0 } as never,
      0,
      {} as HTMLCanvasElement,
      undefined,
      { locale: "ko" },
    );
    expect(renderPage.mock.calls[0]).toMatchObject([0, {}, { locale: "ko" }]);
  });
});
