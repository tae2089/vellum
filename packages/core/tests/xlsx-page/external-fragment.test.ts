import { expect, test } from "vitest";
import { DocxDocumentAdapter } from "../../src/adapters/docx/docx-adapter.js";
import { XlsxDocumentAdapter } from "../../src/adapters/xlsx/xlsx-adapter.js";
import { anchored, linkedBook, linkedDoc } from "./link-fixtures.js";

test.each(["xlsx", "docx"] as const)(
  "%s external hyperlink keeps its specified fragment and query #2951",
  async (format) => {
    const adapter = format === "xlsx" ? new XlsxDocumentAdapter() : new DocxDocumentAdapter();
    const bytes = format === "xlsx" ? linkedBook() : linkedDoc();
    await adapter.load({ bytes, fileName: `links.${format}`, mimeType: "" }, {});
    expect((await adapter.getPageLinks(0))[0]).toMatchObject({
      uri: anchored,
      destPageIndex: null,
    });
  },
);
