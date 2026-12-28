import { expect, test } from "vitest";
import { documentWarnings } from "../../src/document-warnings.js";
import { parseXlsxArchive } from ".././xlsx-test-parse.js";
import { smartArtWorkbook } from "./smart-art-fixture.js";

test.each([false, true])(
  "XLSX SmartArt keeps its anchored space and reports fallback (URI only=%s) #2488",
  async (uriOnly) => {
    const parsed = await parseXlsxArchive(smartArtWorkbook(uriOnly), "smart.xlsx");
    const [placeholder] = parsed.sheets[0]?.charts ?? [];
    expect(placeholder).toMatchObject({
      chart: null,
      fallbackLabel: "Unsupported SmartArt",
      widthPx: 280,
      heightPx: 140,
    });
    expect(parsed.warnings).toContain(documentWarnings.xlsxSmartArt);
  },
);
