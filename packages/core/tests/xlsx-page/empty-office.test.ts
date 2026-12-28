import { expect, test } from "vitest";
import { PptxDocumentAdapter } from "../../src/adapters/pptx/pptx-adapter.js";
import { XlsxDocumentAdapter } from "../../src/adapters/xlsx/xlsx-adapter.js";
import { documentWarnings } from "../../src/document-warnings.js";
import { emptyOffice } from "./empty-office-fixture.js";

test.each(["pptx", "xlsx"] as const)(
  "empty %s explains why there are no displayable or printable pages #2953",
  async (format) => {
    const adapter = format === "xlsx" ? new XlsxDocumentAdapter() : new PptxDocumentAdapter();
    const result = await adapter.load(
      { bytes: emptyOffice(format), fileName: `empty.${format}`, mimeType: "" },
      {},
    );
    expect(result.pageCount).toBe(0);
    expect(result.warnings).toContain(documentWarnings.officeNoVisiblePages);
  },
);
