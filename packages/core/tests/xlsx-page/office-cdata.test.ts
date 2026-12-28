import { expect, test } from "vitest";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { listZipEntries, readZipEntryText } from "../../src/adapters/office-zip.js";
import { parseXlsxArchive } from "../../src/adapters/xlsx/xlsx-parser.js";
import { officeChartTitle, officeXmlFixture } from "./office-xml-fixture.js";

test("normalizes ZIP XML CDATA without changing its literal entities or comments #2674", async () => {
  const source =
    "<!-- <![CDATA[comment]]> --><?keep <![CDATA[pi]]>?><root>one&amp;<![CDATA[<tag>&amp;]]>two<![CDATA[>]]></root>";
  const bytes = buildStoredZip([{ name: "xl/test.xml", data: new TextEncoder().encode(source) }]);
  const [entry] = listZipEntries(bytes);
  expect(await readZipEntryText(bytes, entry)).toBe(
    "<!-- <![CDATA[comment]]> --><?keep <![CDATA[pi]]>?><root>one&amp;&lt;tag&gt;&amp;amp;two&gt;</root>",
  );
});

test("XLSX chart titles and series values from CDATA match plain XML #2674", async () => {
  const normal = await parseXlsxArchive(officeXmlFixture("xlsx", "plain"), "plain.xlsx");
  const encoded = await parseXlsxArchive(officeXmlFixture("xlsx", "cdata"), "cdata.xlsx");
  const chart = encoded.sheets[0]?.charts?.[0]?.chart;
  expect(chart?.title).toBe(officeChartTitle);
  expect(chart?.series[0]?.values).toEqual([4, 8]);
  expect(chart).toEqual(normal.sheets[0]?.charts?.[0]?.chart);
});
