import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { searchOfficePages } from "../src/adapters/office-search.js";

const enc = new TextEncoder();

function buildDocxFromBody(bodyXml: string): Uint8Array {
  return buildStoredZip([
    {
      name: "word/document.xml",
      data: enc.encode(
        `<w:document><w:body>${bodyXml}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1080" w:bottom="1080" w:left="1080" w:right="1080"/></w:sectPr></w:body></w:document>`,
      ),
    },
  ]);
}

function makeCellXml(text: string, opts?: { span?: number; vMerge?: "restart" | "continue" }) {
  const span = opts?.span ? `<w:gridSpan w:val="${opts.span}"/>` : "";
  const vm =
    opts?.vMerge === "restart"
      ? `<w:vMerge w:val="restart"/>`
      : opts?.vMerge === "continue"
        ? `<w:vMerge/>`
        : "";
  return `<w:tc><w:tcPr>${span}${vm}</w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
}

function makeRowXml(cells: string[], opts?: { tblHeader?: boolean | "0" | "false"; hPt?: number }) {
  const hdr =
    opts?.tblHeader === true
      ? "<w:tblHeader/>"
      : opts?.tblHeader === "0" || opts?.tblHeader === "false"
        ? `<w:tblHeader w:val="${opts.tblHeader}"/>`
        : "";
  const h = opts?.hPt ? `<w:trHeight w:val="${Math.round(opts.hPt * 20)}" w:hRule="exact"/>` : "";
  const trPr = hdr || h ? `<w:trPr>${hdr}${h}</w:trPr>` : "";
  return `<w:tr>${trPr}${cells.join("")}</w:tr>`;
}

function cellText(cell: { lines: Array<{ runs: Array<{ text: string }> }> }): string {
  return cell.lines.map((l) => l.runs.map((r) => r.text).join("")).join("");
}

describe("Phase 100-3 #1219: DOCX repeating table header rows (w:tblHeader)", () => {
  it("repeats single leading w:tblHeader row across pages, shifts body rows down, and avoids duplicate search/copy text", async () => {
    const headerRow = makeRowXml([makeCellXml("HDR_COL_A"), makeCellXml("HDR_COL_B")], {
      tblHeader: true,
      hPt: 30,
    });
    // 48 total rows (1 header + 47 body at 30pt each = 1440pt) spans 3 pages WITH header
    // vs 2 pages WITHOUT header (since 2 * 24 = 48 rows fit in 2 pages of 734pt).
    const bodyRows = Array.from({ length: 47 }, (_, i) =>
      makeRowXml([makeCellXml(`ROW_${i + 1}_A`), makeCellXml(`ROW_${i + 1}_B`)], { hPt: 30 }),
    );
    const tblXml = `<w:tbl><w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>${headerRow}${bodyRows.join("")}</w:tbl>`;
    const parsed = await parseDocxArchive(buildDocxFromBody(tblXml), "tblheader-41.docx");
    const layout = layoutDocxDocument(parsed);

    expect(layout.pages.length).toBeGreaterThanOrEqual(2);
    const page1 = layout.pages[0];
    const page2 = layout.pages[1];
    if (!page1 || !page2) throw new Error("Expected at least 2 pages");

    // Page 1 starts with non-repeated header cells.
    const p1HdrCells = page1.cells.filter((c) => cellText(c) === "HDR_COL_A");
    expect(p1HdrCells).toHaveLength(1);
    expect(p1HdrCells[0]?.isRepeatedHeader).toBeUndefined();

    // Page 2 repeats header cells at marginTop (54pt) with isRepeatedHeader: true.
    const p2HdrCells = page2.cells.filter((c) => cellText(c) === "HDR_COL_A");
    expect(p2HdrCells).toHaveLength(1);
    expect(p2HdrCells[0]?.isRepeatedHeader).toBe(true);
    expect(p2HdrCells[0]?.y).toBeCloseTo(54, 1);
    expect(p2HdrCells[0]?.lines[0]?.isRepeatedHeader).toBe(true);

    // Body rows on page 2 are pushed down by the repeated header row height (30pt).
    const p2FirstBody = page2.cells.find((c) => cellText(c).startsWith("ROW_"));
    expect(p2FirstBody).toBeDefined();
    expect(p2FirstBody?.y).toBeCloseTo(54 + 30, 1);

    // Repeated header text is excluded from copy (fullText) and search results.
    expect(page1.fullText).toContain("HDR_COL_A");
    expect(page2.fullText).not.toContain("HDR_COL_A");
    const searchRes = await searchOfficePages(
      "HDR_COL_A",
      undefined,
      () => layout.pages,
      (p) => p,
    );
    expect(searchRes.matches).toHaveLength(1);
    expect(searchRes.matches[0]?.pageIndex).toBe(0);

    // Compare pagination shift against a table without w:tblHeader.
    const noHdrXml = tblXml.replace("<w:tblHeader/>", "");
    const noHdrLayout = layoutDocxDocument(
      await parseDocxArchive(buildDocxFromBody(noHdrXml), "no-hdr.docx"),
    );
    const bodyOnP2WithHdr = page2.cells
      .filter((c) => !c.isRepeatedHeader)
      .map(cellText)
      .filter((t) => t.endsWith("_A"));
    const bodyOnP2WithoutHdr = noHdrLayout.pages[1]?.cells
      .map(cellText)
      .filter((t) => t.endsWith("_A"));
    expect(bodyOnP2WithHdr.length).toBeLessThan(bodyOnP2WithoutHdr.length);
    expect(layout.pages.length).toBe(3);
    expect(noHdrLayout.pages.length).toBe(2);
    expect(
      layout.pages[2]?.cells.filter((c) => cellText(c) === "HDR_COL_A" && c.isRepeatedHeader),
    ).toHaveLength(1);
    expect(layout.pages[2]?.fullText).not.toContain("HDR_COL_A");
  });

  it("repeats multiple leading w:tblHeader rows, preserves colSpan/vMerge, and ignores non-leading or disabled tblHeader", async () => {
    const hdr0 = makeRowXml(
      [makeCellXml("GROUP_HDR", { span: 2 }), makeCellXml("VERT_HDR", { vMerge: "restart" })],
      { tblHeader: true, hPt: 26 },
    );
    const hdr1 = makeRowXml(
      [makeCellXml("SUB_A"), makeCellXml("SUB_B"), makeCellXml("", { vMerge: "continue" })],
      { tblHeader: true, hPt: 26 },
    );
    const bodyRows = Array.from({ length: 30 }, (_, i) =>
      makeRowXml(
        [makeCellXml(`D${i + 1}_A`), makeCellXml(`D${i + 1}_B`), makeCellXml(`D${i + 1}_C`)],
        {
          hPt: 30,
          tblHeader: i === 2 ? true : i === 0 ? "0" : undefined,
        },
      ),
    );
    const tblXml = `<w:tbl><w:tblGrid><w:gridCol w:w="2500"/><w:gridCol w:w="2500"/><w:gridCol w:w="2500"/></w:tblGrid>${hdr0}${hdr1}${bodyRows.join("")}</w:tbl>`;
    const parsed = await parseDocxArchive(buildDocxFromBody(tblXml), "multi-merged-hdr.docx");
    const tableBlock = parsed.blocks.find((b) => b.kind === "table");
    expect(tableBlock?.kind === "table" && tableBlock.headerRowCount).toBe(2);

    const layout = layoutDocxDocument(parsed);
    expect(layout.pages.length).toBeGreaterThanOrEqual(2);
    const p1Vert = layout.pages[0]?.cells.find((c) => cellText(c) === "VERT_HDR");
    const p2Vert = layout.pages[1]?.cells.find((c) => cellText(c) === "VERT_HDR");
    const p2Group = layout.pages[1]?.cells.find((c) => cellText(c) === "GROUP_HDR");
    const p2SubA = layout.pages[1]?.cells.find((c) => cellText(c) === "SUB_A");
    const p2FirstBody = layout.pages[1]?.cells.find((c) => cellText(c).startsWith("D"));
    if (!p1Vert || !p2Vert || !p2Group || !p2SubA || !p2FirstBody) {
      throw new Error("Expected merged header and body cells");
    }

    expect(p1Vert.height).toBeCloseTo(52, 1);
    expect(p2Vert.height).toBeCloseTo(52, 1);
    expect(p2Vert.isRepeatedHeader).toBe(true);
    expect(p2Group.width).toBeCloseTo(p2SubA.width * 2, 1);
    expect(p2FirstBody.y).toBeCloseTo(54 + 52, 1);
    // Non-leading D3 row must NOT repeat on page 2 as header.
    expect(
      layout.pages[1]?.cells.filter((c) => c.isRepeatedHeader && cellText(c) === "D3_A"),
    ).toHaveLength(0);
    // Search matches only once per header label.
    for (const q of ["GROUP_HDR", "VERT_HDR", "SUB_A"]) {
      const res = await searchOfficePages(
        q,
        undefined,
        () => layout.pages,
        (p) => p,
      );
      expect(res.matches).toHaveLength(1);
    }
  });

  it("avoids orphaned header rows at page bottom and terminates safely on oversized headers and all-header tables", async () => {
    // Paragraph leaves < 60pt on page 1, so header (30pt) + first body (30pt) should start cleanly on page 2.
    const filler = Array.from(
      { length: 40 },
      () => `<w:p><w:pPr><w:spacing w:after="200"/></w:pPr><w:r><w:t>Filler</w:t></w:r></w:p>`,
    ).join("");
    const orphanTbl = `<w:tbl><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>${makeRowXml([makeCellXml("ORPHAN_HDR")], { tblHeader: true, hPt: 40 })}${makeRowXml([makeCellXml("BODY_1")], { hPt: 40 })}</w:tbl>`;
    const orphanLayout = layoutDocxDocument(
      await parseDocxArchive(buildDocxFromBody(filler + orphanTbl), "orphan.docx"),
    );
    expect(orphanLayout.pages[0]?.cells.filter((c) => cellText(c) === "ORPHAN_HDR")).toHaveLength(
      0,
    );
    expect(orphanLayout.pages[1]?.cells.filter((c) => cellText(c) === "ORPHAN_HDR")).toHaveLength(
      1,
    );
    expect(orphanLayout.pages[1]?.fullText).toContain("ORPHAN_HDR");

    // All rows marked w:tblHeader -> does not repeat or throw.
    const allHdrTbl = `<w:tbl><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>${makeRowXml([makeCellXml("ONLY_A")], { tblHeader: true, hPt: 40 })}${makeRowXml([makeCellXml("ONLY_B")], { tblHeader: true, hPt: 40 })}</w:tbl>`;
    const allHdrLayout = layoutDocxDocument(
      await parseDocxArchive(buildDocxFromBody(allHdrTbl), "all-hdr.docx"),
    );
    expect(allHdrLayout.pages).toHaveLength(1);

    // Tall header exceeding page height disables repetition without looping.
    const hugeHdrTbl = `<w:tbl><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>${makeRowXml([makeCellXml("HUGE_HDR")], { tblHeader: true, hPt: 730 })}${makeRowXml([makeCellXml("AFTER")], { hPt: 40 })}</w:tbl>`;
    const hugeLayout = layoutDocxDocument(
      await parseDocxArchive(buildDocxFromBody(hugeHdrTbl), "huge-hdr.docx"),
    );
    expect(hugeLayout.pages.length).toBeGreaterThanOrEqual(2);
    expect(hugeLayout.pages[1]?.cells.filter((c) => c.isRepeatedHeader)).toHaveLength(0);
  });

  it("repeats w:tblHeader when an oversized body row splits across multiple pages", async () => {
    const hdr = makeRowXml([makeCellXml("SPLIT_HDR")], { tblHeader: true, hPt: 30 });
    const manyParas = Array.from(
      { length: 65 },
      (_, i) => `<w:p><w:r><w:t>SplitLine_${i + 1}</w:t></w:r></w:p>`,
    ).join("");
    const tallBody = `<w:tr><w:tc>${manyParas}</w:tc></w:tr>`;
    const tblXml = `<w:tbl><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>${hdr}${tallBody}</w:tbl>`;
    const layout = layoutDocxDocument(
      await parseDocxArchive(buildDocxFromBody(tblXml), "split-body.docx"),
    );

    expect(layout.pages.length).toBeGreaterThanOrEqual(2);
    expect(layout.pages[0]?.cells.filter((c) => cellText(c) === "SPLIT_HDR")).toHaveLength(1);
    expect(
      layout.pages[1]?.cells.filter((c) => cellText(c) === "SPLIT_HDR" && c.isRepeatedHeader),
    ).toHaveLength(1);
    const searchRes = await searchOfficePages(
      "SPLIT_HDR",
      undefined,
      () => layout.pages,
      (p) => p,
    );
    expect(searchRes.matches).toHaveLength(1);
  });
});
