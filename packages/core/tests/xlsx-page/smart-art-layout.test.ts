import { expect, test } from "vitest";
import { parseXlsxArchive } from "../../src/adapters/xlsx/xlsx-parser.js";
import { documentWarnings } from "../../src/document-warnings.js";
import { savedSmartArtWorkbook } from "./saved-smart-art-fixture.js";

test.each([
  ["process", "x", "rightArrow"],
  ["vertical", "y", "downArrow"],
] as const)(
  "cacheless linear SmartArt follows model order and the saved %s direction #3745",
  async (mode, axis, arrowType) => {
    const result = await parseXlsxArchive(savedSmartArtWorkbook(false, mode), "flow.xlsx");
    const shapes = result.sheets[0]?.shapes ?? [];
    const nodes = shapes.filter(({ text }) => text);
    expect(nodes.map(({ text }) => text)).toEqual(["자료 준비", "검토 완료"]);
    expect(nodes[1]?.anchorRegion?.[axis]).toBeGreaterThan(nodes[0]?.anchorRegion?.[axis] ?? 1);
    expect(shapes.find(({ prstGeom }) => prstGeom === arrowType)?.anchorRegion).toBeDefined();
    expect(result.warnings ?? []).not.toContain(documentWarnings.xlsxSmartArt);
  },
);

test("saved SmartArt takes precedence and unsupported layouts retain their placeholder #3745", async () => {
  const saved = await parseXlsxArchive(
    savedSmartArtWorkbook(false, "cached-process"),
    "saved.xlsx",
  );
  expect(saved.sheets[0]?.shapes?.map(({ text }) => text)).toEqual(["자료 확인", "결과 정리"]);
  const unsupported = await parseXlsxArchive(savedSmartArtWorkbook(false, "cycle"), "cycle.xlsx");
  expect(unsupported.sheets[0]?.shapes ?? []).toHaveLength(0);
  expect(unsupported.warnings).toContain(documentWarnings.xlsxSmartArt);
});
