import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  afNumberFormat,
  afRangeValidate,
  evaluateFormCalculations,
  executeAcroFormScript,
} from "../src/acroform-js.js";
import { DocxDocumentAdapter } from "../src/adapters/docx/docx-adapter.js";
import {
  applyDocxParagraphEdits,
  buildStoredZip,
  extractDocxParagraphTexts,
  repackageDocxZip,
} from "../src/adapters/docx/docx-serializer.js";
import {
  formatOmmlToPlainText,
  parseOmmlMath,
  parseOoxmlChartXml,
} from "../src/adapters/office-charts-omml.js";
import { listZipEntries, readZipEntryText } from "../src/adapters/office-zip.js";
import { PptxDocumentAdapter } from "../src/adapters/pptx/pptx-adapter.js";

const enc = new TextEncoder();

function makeDocxZip(
  documentXml: string,
  extraFiles: Array<{ name: string; content: string }> = [],
) {
  return buildStoredZip([
    { name: "word/document.xml", data: enc.encode(documentXml) },
    ...extraFiles.map((f) => ({ name: f.name, data: enc.encode(f.content) })),
  ]);
}

async function readDocXmlFromZip(zipBytes: Uint8Array): Promise<string> {
  const entry = listZipEntries(zipBytes).find((e) => e.name === "word/document.xml");
  if (!entry) throw new Error("Missing word/document.xml");
  return readZipEntryText(zipBytes, entry);
}

describe("Batch 4: DOCX serializer, AcroForm JS, OMML math & OOXML charts", () => {
  it("#374 preserves drawings, hyperlinks, breaks, and bold runs on unchanged save and single-paragraph edit", async () => {
    const fixturePath = path.resolve(process.cwd(), "tests/fixtures/rich-korean-sample.docx");
    const originalBytes = new Uint8Array(fs.readFileSync(fixturePath));
    const originalXml = await readDocXmlFromZip(originalBytes);
    const texts = extractDocxParagraphTexts(originalXml);

    const count = (xml: string, pat: RegExp) => (xml.match(pat) ?? []).length;
    const origDrawing = count(originalXml, /<w:drawing\b/g);
    const origLink = count(originalXml, /<w:hyperlink\b/g);
    const origBr = count(originalXml, /<w:br\b/g);
    const origBold = count(originalXml, /<w:b\/>/g);

    // Save all paragraphs unchanged
    const unchangedEdits = texts.map((text, index) => ({ index, text }));
    const savedUnchanged = await readDocXmlFromZip(
      await repackageDocxZip(originalBytes, unchangedEdits),
    );
    expect(count(savedUnchanged, /<w:drawing\b/g)).toBe(origDrawing);
    expect(count(savedUnchanged, /<w:hyperlink\b/g)).toBe(origLink);
    expect(count(savedUnchanged, /<w:br\b/g)).toBe(origBr);
    expect(count(savedUnchanged, /<w:b\/>/g)).toBe(origBold);

    // Edit only paragraph 0 -> other rich paragraphs remain untouched
    const partial = texts.map((text, index) =>
      index === 0
        ? { index, text: "수정된 제목", action: "update" as const }
        : { index, text, unchanged: true },
    );
    const savedPartial = await readDocXmlFromZip(await repackageDocxZip(originalBytes, partial));
    expect(savedPartial).toContain("수정된 제목");
    expect(count(savedPartial, /<w:drawing\b/g)).toBe(origDrawing);
    expect(count(savedPartial, /<w:hyperlink\b/g)).toBe(origLink);
    expect(count(savedPartial, /<w:br\b/g)).toBe(origBr);
  });

  it("#375 persists added and deleted paragraphs while preserving omitted paragraphs in partial edits", async () => {
    const xml =
      "<w:document><w:body><w:p><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p><w:sectPr/></w:body></w:document>";
    const zip = makeDocxZip(xml);

    const addedZip = await repackageDocxZip(zip, [
      { index: 0, text: "A", unchanged: true },
      { index: 1, text: "B", unchanged: true },
      { index: 2, text: "C", action: "add" },
    ]);
    expect(extractDocxParagraphTexts(await readDocXmlFromZip(addedZip))).toEqual(["A", "B", "C"]);

    const deletedZip = await repackageDocxZip(zip, [
      { index: 0, text: "", action: "delete" },
      { index: 1, text: "B", unchanged: true },
    ]);
    expect(extractDocxParagraphTexts(await readDocXmlFromZip(deletedZip))).toEqual(["B"]);

    // Partial edit omitting paragraph 1 must NOT delete paragraph 1
    const partial = applyDocxParagraphEdits(xml, [{ index: 0, text: "A1", action: "update" }]);
    expect(extractDocxParagraphTexts(partial)).toEqual(["A1", "B"]);
  });

  it("#376 persists bold, underline, and paragraph alignment while preserving existing pPr", () => {
    const xml =
      '<w:document><w:body><w:p><w:pPr><w:pStyle w:val="Normal"/><w:jc w:val="left"/></w:pPr><w:r><w:t>Hello</w:t></w:r></w:p></w:body></w:document>';
    const updated = applyDocxParagraphEdits(xml, [
      { index: 0, text: "Hello", bold: true, underline: true, align: "right" },
    ]);
    expect(updated).toContain('<w:pStyle w:val="Normal"/>');
    expect(updated).toContain('<w:jc w:val="right"/>');
    expect(updated).not.toContain('<w:jc w:val="left"/>');
    expect(updated).toContain("<w:b/>");
    expect(updated).toContain('<w:u w:val="single"/>');

    // Toggle underline off and align center
    const toggled = applyDocxParagraphEdits(updated, [
      { index: 0, text: "Hello", bold: true, underline: false, align: "center" },
    ]);
    expect(toggled).toContain('<w:jc w:val="center"/>');
    expect(toggled).not.toContain('<w:u w:val="single"/>');
  });

  it("#408 handles self-closing empty paragraphs without corrupting XML or paragraph indices", () => {
    const xml =
      '<w:document><w:body><w:p><w:r><w:t>FIRST</w:t></w:r></w:p><w:p w:rsidR="1"/><w:p><w:r><w:t>THIRD</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>CELL</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>';
    expect(extractDocxParagraphTexts(xml)).toEqual(["FIRST", "", "THIRD", "CELL"]);

    const edited = applyDocxParagraphEdits(xml, [{ index: 2, text: "UPDATED" }]);
    expect(edited).toContain('<w:p w:rsidR="1"/>');
    expect(edited).not.toContain('<w:p w:rsidR="1"/><w:r>');
    expect(extractDocxParagraphTexts(edited)).toEqual(["FIRST", "", "UPDATED", "CELL"]);
  });

  it("#380 parses USD and other currency prefixes identically and rejects garbage strings", () => {
    const usd = afNumberFormat(1234.5, 2, 0, 0, 0, "USD ", true);
    const dollar = afNumberFormat(1234.5, 2, 0, 0, 0, "$", true);
    const won = afNumberFormat(1234.5, 2, 0, 0, 0, "원", false);
    expect(executeAcroFormScript('AFSimple_Calculate("SUM", "item")', { item: usd }).value).toBe(
      1234.5,
    );
    expect(executeAcroFormScript('AFSimple_Calculate("SUM", "item")', { item: dollar }).value).toBe(
      1234.5,
    );
    expect(executeAcroFormScript('AFSimple_Calculate("SUM", "item")', { item: won }).value).toBe(
      1234.5,
    );
    expect(afRangeValidate(usd, true, 1000, false, 0).valid).toBe(true);
    expect(afRangeValidate("abc", true, 0, false, 100).valid).toBe(false);
    expect(() =>
      executeAcroFormScript('AFSimple_Calculate("SUM", "item")', { item: "not-a-number" }),
    ).toThrow(/Invalid numeric value/);
  });

  it("#429 isolates unsupported field scripts and allows Unicode escapes & quoted field names safely", () => {
    const result = evaluateFormCalculations(
      [
        { name: "date", format: 'AFDate_FormatEx("yyyy-mm-dd")' },
        { name: "total", calculate: "a + 1" },
      ],
      { a: 41, date: "2026-01-01" },
    );
    expect(result.values.total).toBe(42);
    expect(result.errors.date).toBeTruthy();

    const wonFmt = executeAcroFormScript('AFNumber_Format(0, 0, 0, 0, "\\u20a9", true)', {}, 1000);
    expect(wonFmt.value).toBe("₩1,000");

    const docSum = executeAcroFormScript('AFSimple_Calculate("SUM", "document")', {
      document: 77,
    });
    expect(docSum.value).toBe(77);

    // Sandbox still blocks executable global access outside quotes
    expect(() => executeAcroFormScript("document + 1", { a: 1 })).toThrow(/Forbidden identifier/);
  });

  it("#430 preserves nested OMML fractions and sparse chart point idx positions", () => {
    const nestedFrac =
      "<m:oMath><m:f><m:num><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f></m:num><m:den><m:r><m:t>c</m:t></m:r></m:den></m:f></m:oMath>";
    expect(formatOmmlToPlainText(parseOmmlMath(nestedFrac))).toBe("((a/b)/c)");

    const chartXml = `<c:chartSpace><c:chart><c:plotArea><c:barChart><c:ser>
      <c:tx><c:v>Sales</c:v></c:tx>
      <c:cat><c:strLit><c:pt idx="0"><c:v>Jan</c:v></c:pt><c:pt idx="1"><c:v>Feb</c:v></c:pt><c:pt idx="2"><c:v>Mar</c:v></c:pt></c:strLit></c:cat>
      <c:val><c:numLit><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="2"><c:v>3</c:v></c:pt></c:numLit></c:val>
    </c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
    const chart = parseOoxmlChartXml(chartXml);
    expect(chart.series[0]?.categories).toEqual(["Jan", "Feb", "Mar"]);
    expect(chart.series[0]?.values[0]).toBe(1);
    expect(Number.isNaN(chart.series[0]?.values[1])).toBe(true);
    expect(chart.series[0]?.values[2]).toBe(3);
  });

  it("#439 surfaces inline OMML formulas and embedded charts in DOCX and PPTX adapters", async () => {
    const chartXml = `<c:chartSpace><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>Q1 Revenue</a:t></a:r></a:p></c:rich></c:tx></c:title>
      <c:plotArea><c:barChart><c:ser><c:tx><c:v>Rev</c:v></c:tx><c:val><c:numLit><c:pt idx="0"><c:v>10</c:v></c:pt><c:pt idx="1"><c:v>25</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;

    const docxXml = `<w:document><w:body>
      <w:p><w:r><w:t>Area </w:t></w:r><m:oMath><m:r><m:t>x+1</m:t></m:r></m:oMath></w:p>
      <w:p><w:r><w:drawing><wp:inline><wp:extent cx="3810000" cy="2032000"/><a:graphic><a:graphicData><c:chart r:id="rIdChart1"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
    </w:body></w:document>`;
    const docxRels =
      '<Relationships><Relationship Id="rIdChart1" Type="chart" Target="charts/chart1.xml"/></Relationships>';
    const docxBytes = makeDocxZip(docxXml, [
      { name: "word/_rels/document.xml.rels", content: docxRels },
      { name: "word/charts/chart1.xml", content: chartXml },
    ]);

    const docxAdapter = new DocxDocumentAdapter();
    await docxAdapter.load(
      {
        bytes: docxBytes,
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        fileName: "math.docx",
      },
      { assetsPath: "/assets" },
    );
    const docxText = await docxAdapter.getPageText(0);
    expect(docxText.fullText).toContain("Area x+1");
    expect(docxText.fullText).toContain("Q1 Revenue");

    const pptxBytes = buildStoredZip([
      {
        name: "ppt/presentation.xml",
        data: enc.encode(
          '<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId r:id="rId1"/></p:sldIdLst></p:presentation>',
        ),
      },
      {
        name: "ppt/_rels/presentation.xml.rels",
        data: enc.encode(
          '<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>',
        ),
      },
      {
        name: "ppt/slides/slide1.xml",
        data: enc.encode(
          '<p:sld><p:cSld><p:spTree><p:graphicFrame><p:xfrm><a:off x="635000" y="635000"/><a:ext cx="5080000" cy="2540000"/></p:xfrm><a:graphic><a:graphicData><c:chart r:id="rIdCh"/></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>',
        ),
      },
      {
        name: "ppt/slides/_rels/slide1.xml.rels",
        data: enc.encode(
          '<Relationships><Relationship Id="rIdCh" Target="../charts/chart1.xml"/></Relationships>',
        ),
      },
      { name: "ppt/charts/chart1.xml", data: enc.encode(chartXml) },
    ]);

    const pptxAdapter = new PptxDocumentAdapter();
    await pptxAdapter.load(
      {
        bytes: pptxBytes,
        mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        fileName: "deck.pptx",
      },
      { assetsPath: "/assets" },
    );
    const slideText = await pptxAdapter.getPageText(0);
    expect(slideText.fullText).toContain("Q1 Revenue");
  });
});
