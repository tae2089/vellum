import { expect, test } from "vitest";
import { parseXlsxArchive } from "../../src/adapters/xlsx/xlsx-parser.js";
import { documentWarnings } from "../../src/document-warnings.js";
import { getMessages } from "../../src/i18n.js";
import { connectorWorkbook } from "./office-warning-fixture.js";

test("connector-only drawing emits the translatable Office warning #2462", async () => {
  const { warnings } = await parseXlsxArchive(connectorWorkbook(), "connectors.xlsx");
  expect(warnings).toEqual([documentWarnings.xlsxConnector]);
  expect(getMessages("ko").ui.documentWarningMessages?.[documentWarnings.xlsxConnector]).toMatch(
    /연결선 도형/,
  );
  expect(getMessages("en").ui.documentWarningMessages?.[documentWarnings.xlsxConnector]).toBe(
    documentWarnings.xlsxConnector,
  );
});
