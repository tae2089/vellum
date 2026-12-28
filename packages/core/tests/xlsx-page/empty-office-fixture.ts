import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { fixtureWorkbookBytes } from "../xlsx-workbook-fixture.js";

export function emptyOffice(format: "xlsx" | "pptx") {
  if (format === "xlsx") {
    return fixtureWorkbookBytes([{ name: "Hidden", state: "hidden", rows: [["hidden value"]] }]);
  }
  return buildStoredZip([
    {
      name: "ppt/presentation.xml",
      data: new TextEncoder().encode(
        '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldIdLst/><p:sldSz cx="9144000" cy="6858000"/></p:presentation>',
      ),
    },
  ]);
}
