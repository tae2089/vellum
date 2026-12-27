import { describe, expect, it } from "vitest";
import {
  findAllTagRanges,
  findTopLevelTagRanges,
} from "../src/adapters/docx/docx-paragraph-scan.js";
import {
  findAllChangeSpans,
  findTopLevelChangeSpans,
} from "../src/adapters/docx/docx-review-xml.js";
import {
  decodeXmlEntities as decodeDocxEntities,
  matchTagBlocks,
} from "../src/adapters/docx/docx-xml.js";
import { decodeXml } from "../src/adapters/docx/docx-xml-utils.js";
import { parseOoxmlChartXml } from "../src/adapters/office-charts-omml.js";
import { DOCX_MAX_XML_DEPTH, OFFICE_MAX_XML_DEPTH } from "../src/adapters/office-limits.js";
import { formatOmmlToPlainText, parseOmmlMath } from "../src/adapters/office-omml.js";
import {
  extractAllTagBodies,
  matchBalancedTags,
  type XmlTagMatchStats,
} from "../src/adapters/office-xml-balance.js";
import { walkShapeTree } from "../src/adapters/pptx/pptx-shapes.js";
import { filterXfdfByAnnotationIds } from "../src/annotation-xfdf-filter.js";
import {
  decodeXmlEntities,
  decodeXmlEntitiesWithStats,
  MAX_XML_ENTITY_LENGTH,
  type XmlEntityDecodeStats,
} from "../src/xml-entities.js";

function measureEntityScan(input: string): XmlEntityDecodeStats {
  return decodeXmlEntitiesWithStats(input).stats;
}

function measureTagScan(
  xml: string,
  tags: readonly string[],
  allowPrefix = false,
): XmlTagMatchStats {
  const stats: XmlTagMatchStats = { steps: 0, maxDepthSeen: 0 };
  matchBalancedTags(xml, tags, { allowPrefix, stats });
  return stats;
}

describe("Phase 98-3 #1282: bounded linear shared XML entity decoding", () => {
  it("bounds semicolon search window to MAX_XML_ENTITY_LENGTH", () => {
    const overLongName = `&${"a".repeat(MAX_XML_ENTITY_LENGTH + 1)};`;
    const overLongDec = `&#${"1".repeat(MAX_XML_ENTITY_LENGTH)};`;
    const overLongHex = `&#x${"a".repeat(MAX_XML_ENTITY_LENGTH)};`;
    expect(decodeXmlEntities(overLongName)).toBe(overLongName);
    expect(decodeXmlEntities(overLongDec)).toBe(overLongDec);
    expect(decodeXmlEntities(overLongHex)).toBe(overLongHex);

    const trailingHuge = `&${"z".repeat(4000)};`;
    const stats = measureEntityScan(trailingHuge);
    expect(stats.decodedCount).toBe(0);
    // Bounded probe (<= MAX_XML_ENTITY_LENGTH + 1) plus one linear forward jump over remaining tail.
    expect(stats.scannedChars).toBeLessThanOrEqual(trailingHuge.length + MAX_XML_ENTITY_LENGTH + 2);
  });

  it("unifies Office and XFDF on the exact same decoding rules without double-unescaping", () => {
    const samples = [
      "A & B &amp; &lt;tag&gt; &quot;q&quot; &apos;s&apos;",
      "&#65;&#x42; &#xD55C;&#44544; &#x2605;",
      "&amp;#xD55C; &amp;lt; &unknown; &; &#; &#x; &#+65; &#x+1;",
      "&#x110000; &#xD800; &#0; &#x09;",
      "&toString; &constructor; &hasOwnProperty;",
      "& && &   &&&",
    ];
    for (const s of samples) {
      const shared = decodeXmlEntities(s);
      expect(decodeXml(s)).toBe(shared);
      expect(decodeDocxEntities(s)).toBe(shared);
    }
    expect(decodeXmlEntities("&amp;#xD55C;")).toBe("&#xD55C;");
    expect(decodeXmlEntities("A & B")).toBe("A & B");
    expect(decodeXmlEntities("&#xD55C;&#44544;")).toBe("한글");
    expect(decodeXmlEntities("&toString;")).toBe("&toString;");
    expect(decodeXmlEntities("&constructor;")).toBe("&constructor;");

    const id = "a&b&#xD55C;";
    const xfdf = `<xfdf><annots><text name="a&amp;b&amp;#xD55C;" page="0" rect="0,0,1,1"/></annots></xfdf>`;
    const filtered = filterXfdfByAnnotationIds(xfdf, [{ id }], [id]);
    expect(filtered).toContain('name="a&amp;b&amp;#xD55C;"');
  });

  it("scales strictly linearly (2x input ≈ 2x scanned chars) on malformed entity floods", () => {
    const n = 2_000;
    const patterns = [
      (count: number) => "&".repeat(count),
      (count: number) => "&#".repeat(count),
      (count: number) => "&unclosed".repeat(count),
      (count: number) => `&#${"9".repeat(MAX_XML_ENTITY_LENGTH + 4)};`.repeat(count),
    ];
    for (const build of patterns) {
      const s1 = measureEntityScan(build(n)).scannedChars;
      const s2 = measureEntityScan(build(n * 2)).scannedChars;
      const ratio = s2 / s1;
      expect(ratio).toBeGreaterThanOrEqual(1.95);
      expect(ratio).toBeLessThanOrEqual(2.05);
    }
  });
});

describe("Phase 98-3 #1289: single-pass Office XML tag matching and shared depth limit", () => {
  it("shares a single OFFICE_MAX_XML_DEPTH cap across DOCX, PPTX, math, and charts", () => {
    expect(DOCX_MAX_XML_DEPTH).toBe(OFFICE_MAX_XML_DEPTH);
    const over = OFFICE_MAX_XML_DEPTH + 10;

    // DOCX tag matcher, paragraph scan, and review scan
    const docxDeep = `${"<w:p>".repeat(over)}x${"</w:p>".repeat(over)}`;
    expect(() => matchTagBlocks(docxDeep, "w:p")).toThrow(/nesting depth/i);
    expect(() => findTopLevelTagRanges(docxDeep, "w:p")).toThrow(/nesting depth/i);
    expect(() => findAllTagRanges(docxDeep, "w:p")).toThrow(/nesting depth/i);

    const insDeep = `${"<w:ins>".repeat(over)}x${"</w:ins>".repeat(over)}`;
    expect(() => findTopLevelChangeSpans(insDeep)).toThrow(/nesting depth/i);
    expect(() => findAllChangeSpans(insDeep)).toThrow(/nesting depth/i);

    // PPTX nested group shapes
    const pptxDeep = `<p:spTree>${"<p:grpSp>".repeat(over)}<p:sp/>${"</p:grpSp>".repeat(over)}</p:spTree>`;
    expect(() =>
      walkShapeTree(pptxDeep, {
        rels: new Map(),
        chartMap: new Map(),
        theme: new Map(),
        slideNumber: 1,
      }),
    ).toThrow(/nesting depth/i);

    // Math (OMML) nested fractions
    const ommlDeep = `<m:oMath>${"<m:f><m:num>".repeat(over)}x${"</m:num></m:f>".repeat(over)}</m:oMath>`;
    expect(() => parseOmmlMath(ommlDeep)).toThrow(/nesting depth/i);

    // Chart nested plot/series tags
    const chartDeep = `<c:chartSpace><c:chart><c:plotArea>${"<c:barChart>".repeat(over)}${"</c:barChart>".repeat(over)}</c:plotArea></c:chart></c:chartSpace>`;
    expect(() => parseOoxmlChartXml(chartDeep)).toThrow(/nesting depth/i);
  });

  it("matches tags in a single linear pass (2x input ≈ 2x steps) including incomplete tags", () => {
    const n = 1_000;
    const cases: Array<[() => { xml: string; tags: readonly string[]; allowPrefix?: boolean }]> = [
      [() => ({ xml: "<m:f><m:r><m:t>x</m:t></m:r></m:f>".repeat(n), tags: ["m:f", "m:r"] })],
      [() => ({ xml: "<w:pPr/>".repeat(n), tags: ["w:p"] })],
      [() => ({ xml: `<m:f>${"<m:r><m:t>v</m:t></m:r>".repeat(n)}`, tags: ["m:f", "m:r"] })],
      [() => ({ xml: "<ns:Item id='1'/>".repeat(n), tags: ["Item"], allowPrefix: true })],
    ];
    for (const [make] of cases) {
      const a = make();
      const s1 = measureTagScan(a.xml, a.tags, a.allowPrefix).steps;
      const b = make();
      const doubled =
        a.tags[0] === "m:f" && !b.xml.endsWith("</m:f>")
          ? `<m:f>${"<m:r><m:t>v</m:t></m:r>".repeat(n * 2)}`
          : b.xml + b.xml;
      const s2 = measureTagScan(doubled, b.tags, b.allowPrefix).steps;
      const ratio = s2 / s1;
      expect(ratio).toBeGreaterThanOrEqual(1.9);
      expect(ratio).toBeLessThanOrEqual(2.1);
    }

    // Unclosed <c:ser> tags must also finish cleanly in linear time without regex backtracking.
    const unclosedCharts = `<c:barChart>${"<c:ser><c:tx><c:v>x</c:v></c:tx>".repeat(120)}</c:barChart>`;
    expect(extractAllTagBodies(unclosedCharts, "c:ser")).toEqual([]);
  });

  it("preserves exact parsing results for valid DOCX, PPTX, OMML, and chart XML", () => {
    // Trailing whitespace before '>' and quoted '>' inside attributes
    const docx = `<w:p id="a>b" ><w:r><w:t><![CDATA[1</w:t>2]]></w:t></w:r></w:p><w:pPr/>`;
    const pBlocks = matchTagBlocks(docx, "w:p");
    expect(pBlocks).toHaveLength(1);
    expect(pBlocks[0]?.body).toBe("<w:r><w:t><![CDATA[1</w:t>2]]></w:t></w:r>");
    const pRanges = findTopLevelTagRanges(docx, "w:p");
    expect(pRanges[0]?.openEnd).toBe(docx.indexOf("<w:r>"));
    expect(docx.slice(pRanges[0]?.openEnd, pRanges[0]?.closeStart)).toBe(pBlocks[0]?.body);

    // Tracked changes with trailing whitespace in open tag
    const rev = `<w:ins w:id="1" >added<w:del w:id="2"/>gone</w:ins>`;
    const topChanges = findTopLevelChangeSpans(rev);
    expect(topChanges).toHaveLength(1);
    expect(rev.slice(topChanges[0]?.openEnd, topChanges[0]?.closeStart)).toBe(
      `added<w:del w:id="2"/>gone`,
    );
    expect(findAllChangeSpans(rev)).toHaveLength(2);

    // Namespace prefix matching
    const rels = `<ns:Relationship Id="rId1" Target="a.xml"/><Relationship Id="rId2" Target="b.xml"></Relationship>`;
    expect(matchTagBlocks(rels, "Relationship")).toHaveLength(2);

    // OMML math parsing
    const omml = `<m:oMath><m:f><m:num><m:r><m:t>a &amp; b</m:t></m:r></m:num><m:den><m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:den></m:f></m:oMath>`;
    expect(formatOmmlToPlainText(parseOmmlMath(omml))).toBe("(a & b/x^2)");

    // OOXML chart parsing (combo chart + direct title + entities)
    const chartXml = `
      <c:chartSpace><c:chart>
        <c:title><c:tx><c:rich><a:p><a:r><a:t>Sales &amp; Growth</a:t></a:r></a:p></c:rich></c:tx></c:title>
        <c:plotArea>
          <c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>
            <c:ser><c:tx><c:v>Rev &amp; Q1</c:v></c:tx><c:cat><c:strRef><c:strCache><c:pt idx="0"><c:v>Jan</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>42</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser>
          </c:barChart>
          <c:lineChart>
            <c:ser><c:tx><c:v>Target</c:v></c:tx><c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>50</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser>
          </c:lineChart>
        </c:plotArea>
      </c:chart></c:chartSpace>`;
    const chart = parseOoxmlChartXml(chartXml);
    expect(chart.title).toBe("Sales & Growth");
    expect(chart.barDir).toBe("col");
    expect(chart.series).toHaveLength(2);
    expect(chart.series[0]?.name).toBe("Rev & Q1");
    expect(chart.series[0]?.values).toEqual([42]);
    expect(chart.series[1]?.seriesType).toBe("line");
  });
});
