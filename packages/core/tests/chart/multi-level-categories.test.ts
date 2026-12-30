import { expect, test } from "vitest";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";
import { renderOoxmlChartToCanvas } from "../../src/adapters/office-chart-render.js";
import { extractLimitedTagBodies } from "../../src/adapters/office-xml-balance.js";
import { parseDocxArchive } from "../docx-test-parse.js";
import { parseXlsxArchive } from "../xlsx-test-parse.js";

function categoryChart(levels: string[]) {
  return parseOoxmlChartXml(
    `<c:barChart><c:ser><c:cat><c:multiLvlStrRef><c:multiLvlStrCache>${levels.join("")}</c:multiLvlStrCache></c:multiLvlStrRef></c:cat><c:val><c:v>5</c:v></c:val></c:ser></c:barChart>`,
  );
}

const supportedLevels = Array.from(
  { length: 8 },
  (_, i) => `<c:lvl><c:pt idx="0"><c:v>L${i}</c:v></c:pt></c:lvl>`,
);

test("#4110 preserves all eight supported category levels without warnings", () => {
  const chart = categoryChart(supportedLevels);
  expect(chart.series[0]).toMatchObject({
    categories: ["L0"],
    categoryLevels: [["L1"], ["L2"], ["L3"], ["L4"], ["L5"], ["L6"], ["L7"]],
    values: [5],
  });
  expect(chart.warnings).toBeUndefined();
});

test("#4110 reports the ninth category level and preserves the chart", () => {
  const chart = categoryChart([
    ...supportedLevels,
    '<c:lvl><c:pt idx="0"><c:v>L8</c:v></c:pt></c:lvl>',
  ]);
  expect(chart.series).toEqual(categoryChart(supportedLevels).series);
  expect(chart.warnings).toEqual([
    "Omitted 1 of the chart's category levels because the limit is 8 per series.",
  ]);
});

test("#4110 counts large excess inputs without parsing their point indices", () => {
  const ignored = '<c:lvl><c:pt idx="999999999"><c:v>L8</c:v></c:pt></c:lvl>';
  const chart = categoryChart([
    ...supportedLevels,
    "<!-- <c:lvl/> -->",
    "<![CDATA[<c:lvl/>]]>",
    ...Array<string>(1200).fill(ignored),
  ]);
  expect(chart.series).toEqual(categoryChart(supportedLevels).series);
  expect(chart.warnings).toEqual([
    "Omitted 1200 of the chart's category levels because the limit is 8 per series.",
  ]);
});

test("#4110 the bounded scanner counts recovered siblings and excludes nested matches", () => {
  const xml = "<lvl>first<lvl>nested</lvl></lvl><lvl><lvl>second</lvl><lvl/><lvl>fourth</lvl>";
  expect(extractLimitedTagBodies(xml, "lvl", 2)).toEqual({
    bodies: ["first<lvl>nested</lvl>", "second"],
    omitted: 2,
  });
});

const chartWithExcessLevel = `<c:chartSpace><c:chart><c:plotArea><c:barChart><c:ser><c:cat><c:multiLvlStrRef><c:multiLvlStrCache>${supportedLevels.join("")}<c:lvl><c:pt idx="0"><c:v>L8</c:v></c:pt></c:lvl></c:multiLvlStrCache></c:multiLvlStrRef></c:cat><c:val><c:pt idx="0"><c:v>5</c:v></c:pt></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
const relationship = (target: string, type?: string) =>
  `<Relationships><Relationship Id="ref" Target="${target}"${type ? ` Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}"` : ""}/></Relationships>`;
const reason = "Omitted 1 of the chart's category levels because the limit is 8 per series.";
const zip = (parts: Record<string, string>) =>
  buildStoredZip(
    Object.entries(parts).map(([name, body]) => ({ name, data: new TextEncoder().encode(body) })),
  );

test("#4110 DOCX reports partial category levels while keeping the chart", async () => {
  const bytes = zip({
    "word/document.xml": `<w:document><w:body><w:p><w:r><w:drawing><wp:extent cx="3000000" cy="2000000"/><c:chart r:id="ref"/></w:drawing></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": relationship("charts/chart1.xml", "chart"),
    "word/charts/chart1.xml": chartWithExcessLevel,
  });
  const doc = await parseDocxArchive(bytes, "category-levels.docx");
  expect(doc.warnings).toContain(`Chart (word/charts/chart1.xml): ${reason}`);
  const chart = doc.blocks.find((block) => block.kind === "chart")?.chart;
  expect(chart?.series).toEqual(categoryChart(supportedLevels).series);
});

test.each([true, false])(
  "#4110 XLSX reports partial category levels with data: %s",
  async (hasData) => {
    const bytes = zip({
      "xl/workbook.xml":
        '<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="ref"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels": relationship("worksheets/sheet1.xml"),
      "xl/worksheets/sheet1.xml": '<worksheet><sheetData/><drawing r:id="ref"/></worksheet>',
      "xl/worksheets/_rels/sheet1.xml.rels": relationship("../drawings/drawing1.xml"),
      "xl/drawings/drawing1.xml":
        '<xdr:wsDr><xdr:twoCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:row>1</xdr:row></xdr:from><xdr:to><xdr:col>4</xdr:col><xdr:row>8</xdr:row></xdr:to><c:chart r:id="ref"/></xdr:twoCellAnchor></xdr:wsDr>',
      "xl/drawings/_rels/drawing1.xml.rels": relationship("../charts/chart1.xml"),
      "xl/charts/chart1.xml": hasData
        ? chartWithExcessLevel
        : chartWithExcessLevel.replace('<c:val><c:pt idx="0"><c:v>5</c:v></c:pt></c:val>', ""),
    });
    const workbook = await parseXlsxArchive(bytes, "category-levels.xlsx");
    expect(workbook.warnings).toContain(`Chart (xl/charts/chart1.xml): ${reason}`);
    const chart = workbook.sheets[0]?.charts?.[0]?.chart;
    if (!hasData) {
      expect(workbook.warnings).toContain("Unsupported or empty chart: xl/charts/chart1.xml");
      expect(chart).toBeNull();
      return;
    }
    expect(chart?.series[0]).toMatchObject({
      categories: ["L0"],
      categoryLevels: [["L1"], ["L2"], ["L3"], ["L4"], ["L5"], ["L6"], ["L7"]],
      values: [5],
    });
  },
);

test("#2522 parent groups are placed below and centered across their leaf categories", () => {
  const pt = (idx: number, v: string) => `<c:pt idx="${idx}"><c:v>${v}</c:v></c:pt>`;
  const leaves = pt(0, "1Q") + pt(1, "2Q") + pt(2, "1Q") + pt(3, "2Q");
  const years = pt(0, "2025") + pt(2, "2026");
  const chart = parseOoxmlChartXml(
    `<c:barChart><c:ser><c:cat><c:multiLvlStrRef><c:multiLvlStrCache><c:lvl>${leaves}</c:lvl><c:lvl>${years}</c:lvl></c:multiLvlStrCache></c:multiLvlStrRef></c:cat><c:val><c:v>5</c:v><c:v>8</c:v><c:v>7</c:v><c:v>6</c:v></c:val></c:ser></c:barChart>`,
  );
  expect(chart.series[0]?.categories).toEqual(["1Q", "2Q", "1Q", "2Q"]);
  const labels: Array<{ text: string; x: number; y: number }> = [];
  const ctx = {
    save() {},
    restore() {},
    beginPath() {},
    stroke() {},
    moveTo() {},
    lineTo() {},
    fillRect() {},
    strokeRect() {},
    measureText: (s: string) => ({ width: s.length * 5 }),
    fillText(text: string, x: number, y: number) {
      labels.push({ text, x, y });
    },
  };
  renderOoxmlChartToCanvas(ctx as unknown as CanvasRenderingContext2D, chart, {
    x: 0,
    y: 0,
    width: 450,
    height: 300,
  });
  const quarters = labels.filter(({ text }) => text.endsWith("Q"));
  const year = labels.find(({ text }) => text === "2025");
  expect(quarters).toHaveLength(4);
  expect(year?.x).toBe(((quarters[0]?.x ?? 0) + (quarters[1]?.x ?? 0)) / 2);
  expect(year?.y ?? 0).toBeGreaterThan(quarters[0]?.y ?? 0);
});
