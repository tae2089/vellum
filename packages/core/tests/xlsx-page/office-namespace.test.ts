import { expect, test } from "vitest";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { listZipEntries, readZipEntryText } from "../../src/adapters/office-zip.js";
import { XlsxDocumentAdapter } from "../../src/adapters/xlsx/xlsx-adapter.js";
import { parseXlsxArchive } from "../../src/adapters/xlsx/xlsx-parser.js";
import { officeChartTitle, officeLink, officeXmlFixture } from "./office-xml-fixture.js";

const ns = "http://schemas.openxmlformats.org";

test("OOXML names are normalized by scoped namespace while text, attribute values, comments and PIs stay literal #2673", async () => {
  const xml = `<?keep ns0:note?><ns0:document xmlns:ns0="${ns}/wordprocessingml/2006/main" xmlns:keep="urn:user"><!-- <ns0:t>comment</ns0:t> --><ns0:p ns0:val="ns0:literal" keep:value=" xmlns:ns0='urn:fake' ">ns0:text<ns0:r xmlns:ns0="${ns}/drawingml/2006/main"><ns0:t>nested</ns0:t></ns0:r><ns0:r xmlns:ns0="urn:unknown"><ns0:t>unknown</ns0:t></ns0:r><ns0:t>outer</ns0:t></ns0:p></ns0:document>`;
  const bytes = buildStoredZip([
    { name: "word/document.xml", data: new TextEncoder().encode(xml) },
  ]);
  const [entry] = listZipEntries(bytes);
  const normalized = await readZipEntryText(bytes, entry);
  expect(normalized).toContain(
    '<w:p w:val="ns0:literal" keep:value=" xmlns:ns0=\'urn:fake\' ">ns0:text',
  );
  expect(normalized).toContain("<a:t>nested</a:t>");
  expect(normalized).toContain("<ns0:t>unknown</ns0:t>");
  expect(normalized).toContain("<w:t>outer</w:t></w:p></w:document>");
  expect(normalized).toContain("<?keep ns0:note?>");
  expect(normalized).toContain("<!-- <ns0:t>comment</ns0:t> -->");
});

test("aliased XLSX workbook parts preserve chart and link targets #2673", async () => {
  const bytes = officeXmlFixture("xlsx", "aliases");
  const workbook = await parseXlsxArchive(bytes, "aliases.xlsx");
  expect(workbook.sheets[0]?.charts?.[0]?.chart?.title).toBe(officeChartTitle);
  const adapter = new XlsxDocumentAdapter();
  await adapter.load({ bytes, fileName: "aliases.xlsx", mimeType: "" }, {});
  expect(await adapter.getPageLinks(0)).toEqual(
    expect.arrayContaining([expect.objectContaining({ uri: officeLink })]),
  );
});
