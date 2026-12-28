import { expect, test } from "vitest";
import { resolveAnchorBounds } from "../../src/adapters/xlsx/xlsx-overlays.js";
import { parseXlsxArchive } from "../../src/adapters/xlsx/xlsx-parser.js";
import { computeXlsxGridLayout } from "../../src/adapters/xlsx/xlsx-renderer.js";
import { documentWarnings } from "../../src/document-warnings.js";
import { savedSmartArtWorkbook } from "./saved-smart-art-fixture.js";

test.each([false, true])(
  "saved SmartArt maps stored boxes into its worksheet anchor (two cells=%s) #3404",
  async (twoCells) => {
    const parsed = await parseXlsxArchive(savedSmartArtWorkbook(twoCells), "art.xlsx");
    const sheet = parsed.sheets[0];
    expect(sheet?.shapes?.map((shape) => shape.text)).toEqual(["자료 확인", "결과 정리"]);
    expect(parsed.warnings ?? []).not.toContain(documentWarnings.xlsxSmartArt);
    expect(sheet?.charts ?? []).toHaveLength(0);
    const [first, second] = sheet?.shapes ?? [];
    if (!sheet || !first || !second) throw new Error("Missing saved diagram");
    const layout = computeXlsxGridLayout(sheet);
    const a = resolveAnchorBounds(first, layout, 24, 18);
    const b = resolveAnchorBounds(second, layout, 24, 18);
    expect(a?.width).toBeGreaterThan(100);
    expect(a?.y).toBeCloseTo(b?.y ?? 0);
    expect(b?.x ?? 0).toBeGreaterThan((a?.x ?? 0) + (a?.width ?? 0));
  },
);
