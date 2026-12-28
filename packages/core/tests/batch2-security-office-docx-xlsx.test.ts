import { describe, expect, it, vi } from "vitest";
import { parseDocxArchive } from "../src/adapters/docx/docx-parser.js";
import { exportDocxLayoutToPdf } from "../src/adapters/docx/docx-pdf-export.js";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { findPageTextMatches } from "../src/adapters/office-adapter.js";
import { listZipEntries, readZipEntryBytes } from "../src/adapters/office-zip.js";
import { XlsxDocumentAdapter } from "../src/adapters/xlsx/xlsx-adapter.js";
import { parseXlsxArchive } from "../src/adapters/xlsx/xlsx-parser.js";
import { buildXlsxPageSpans, computeXlsxGridLayout } from "../src/adapters/xlsx/xlsx-renderer.js";
import type { WebFontLoader } from "../src/fonts/font-loader.js";

const enc = new TextEncoder();

describe("Batch 2 regression tests (#281, #294, #295, #298, #309, #310, #314)", () => {
  it("#294 rejects ZIP entry exceeding max decompressed size limit", async () => {
    const big = new Uint8Array(2048);
    const zip = buildStoredZip([{ name: "big.bin", data: big }]);
    const entry = listZipEntries(zip)[0];
    if (!entry) throw new Error("missing entry");
    await expect(readZipEntryBytes(zip, entry, { maxBytes: 1024 })).rejects.toThrow(/size limit/i);
    await expect(readZipEntryBytes(zip, entry, { maxBytes: 4096 })).resolves.toHaveLength(2048);
  });

  it("#295 terminates on zero-length regex matches over emoji surrogate pairs", () => {
    const text = "abc 😀 def";
    const spans = [
      {
        text,
        rect: { left: 0.1, top: 0.1, width: 0.8, height: 0.05 },
        fontSize: 12,
        charStart: 0,
        charEnd: text.length,
      },
    ];
    const matches = findPageTextMatches(0, text, spans, /x*/gu);
    expect(Array.isArray(matches)).toBe(true);
    const exact = findPageTextMatches(0, text, spans, /😀/gu);
    expect(exact).toHaveLength(1);
  });

  it("#281 excludes off-canvas truncated XLSX columns instead of mapping them to column A", () => {
    const cells = new Map([
      ["0:0", { row: 0, col: 0, ref: "A1", value: "222", rawType: "n" as const }],
      ["0:207", { row: 0, col: 207, ref: "GZ1", value: "9876", rawType: "n" as const }],
    ]);
    const sheet = {
      name: "Sheet1",
      rows: 1,
      cols: 208,
      cells,
      merges: [],
      colWidths: new Map<number, number>(),
    };
    const layout = computeXlsxGridLayout(sheet, 0, 1);
    const { spans, fullText } = buildXlsxPageSpans(sheet, layout);
    expect(layout.truncatedCols).toBe(true);
    expect(fullText).toContain("222");
    expect(fullText).not.toContain("9876");
    expect(spans.map((s) => s.text)).toEqual(["222"]);
  });

  it("#298 allows full-column XLSX merges like A1:A1048576 without throwing", async () => {
    const zip = buildStoredZip([
      {
        name: "xl/workbook.xml",
        data: enc.encode(
          '<workbook><sheets><sheet name="Big" sheetId="1" r:id="rId1"/></sheets></workbook>',
        ),
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        data: enc.encode(
          '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
        ),
      },
      {
        name: "xl/worksheets/sheet1.xml",
        data: enc.encode(
          '<worksheet><sheetData><row r="1"><c r="A1"><v>42</v></c></row></sheetData><mergeCells><mergeCell ref="A1:A1048576"/></mergeCells></worksheet>',
        ),
      },
    ]);
    const wb = await parseXlsxArchive(zip, "full-col.xlsx");
    expect(wb.sheets[0]?.merges).toHaveLength(1);
    expect(wb.sheets[0]?.cells.get("0:0")?.value).toBe("42");
  });

  it("#309 & #310 export Korean symbols (①→■㎡★Ω) and list markers in DOCX PDF export", async () => {
    const pdfBytes = await exportDocxLayoutToPdf(
      [
        {
          pageIndex: 0,
          width: 595,
          height: 842,
          lines: [
            {
              x: 72,
              y: 72,
              width: 300,
              height: 16,
              align: "left",
              listMarker: "1.",
              runs: [
                {
                  text: "가①→■㎡★Ω abc",
                  x: 0,
                  width: 140,
                  style: {
                    fontSize: 12,
                    bold: false,
                    italic: false,
                    underline: false,
                    strike: false,
                    color: "#000000",
                  },
                },
              ],
            },
          ],
          cells: [],
          images: [],
          shapes: [],
          links: [],
        },
      ],
      {
        title: "Symbols",
        pageSetup: {
          width: 595,
          height: 842,
          marginTop: 54,
          marginRight: 54,
          marginBottom: 54,
          marginLeft: 54,
        },
        blocks: [],
        headerText: "",
        footerText: "",
        media: new Map(),
        comments: [],
      },
    );
    const pdfStr = new TextDecoder("latin1").decode(pdfBytes);
    expect(pdfStr.startsWith("%PDF-1.4")).toBe(true);
    expect(pdfStr).toContain("(1.) Tj");
    expect(pdfStr).toContain("( abc) Tj");
  });

  it("#314 resets sub-list counters on parent increment and deduplicates mc:AlternateContent", async () => {
    const docXml = `<w:document><w:body>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>A</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>a</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>b</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>B</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>c</w:t></w:r></w:p>
      <w:p><mc:AlternateContent><mc:Choice><w:r><w:t>BOX</w:t></w:r></mc:Choice><mc:Fallback><w:r><w:t>BOX</w:t></w:r></mc:Fallback></mc:AlternateContent></w:p>
    </w:body></w:document>`;
    const numXml = `<w:numbering>
      <w:abstractNum w:abstractNumId="0">
        <w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl>
        <w:lvl w:ilvl="1"><w:numFmt w:val="decimal"/></w:lvl>
      </w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
    </w:numbering>`;
    const zip = buildStoredZip([
      { name: "word/document.xml", data: enc.encode(docXml) },
      { name: "word/numbering.xml", data: enc.encode(numXml) },
    ]);
    const parsed = await parseDocxArchive(zip, "lists.docx");
    const markers = parsed.blocks
      .filter((b) => b.kind === "paragraph")
      .map((b) => b.listMarker)
      .filter(Boolean);
    expect(markers).toEqual(["1.", "1.", "2.", "2.", "1."]);
    const boxPara = parsed.blocks.find(
      (b) => b.kind === "paragraph" && b.runs.some((r) => r.text.includes("BOX")),
    );
    expect(
      boxPara && boxPara.kind === "paragraph" ? boxPara.runs.map((r) => r.text).join("") : "",
    ).toBe("BOX");
  });

  it("#284 ignores stale XlsxDocumentAdapter.load() completing after a newer load", async () => {
    const makeXlsx = (val: string) =>
      buildStoredZip([
        {
          name: "xl/workbook.xml",
          data: enc.encode(
            '<workbook><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>',
          ),
        },
        {
          name: "xl/_rels/workbook.xml.rels",
          data: enc.encode(
            '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
          ),
        },
        {
          name: "xl/worksheets/sheet1.xml",
          data: enc.encode(
            `<worksheet><sheetData><row r="1"><c r="A1"><v>${val}</v></c></row></sheetData></worksheet>`,
          ),
        },
      ]);

    let resolveFirstFont: (() => void) | undefined;
    let markFirstFontStarted: (() => void) | undefined;
    const firstFontStarted = new Promise<void>((res) => {
      markFirstFontStarted = res;
    });
    let callCount = 0;
    const fontLoader = {
      loadFontsForDocument: vi.fn(() => {
        callCount += 1;
        if (callCount === 1) {
          markFirstFontStarted?.();
          return new Promise((res) => {
            resolveFirstFont = () => res({ familyMap: new Map(), loadedFamilies: [] });
          });
        }
        return Promise.resolve({ familyMap: new Map(), loadedFamilies: [] });
      }),
    } as unknown as WebFontLoader;

    const adapter = new XlsxDocumentAdapter(fontLoader);
    const load1 = adapter.load(
      { bytes: makeXlsx("111"), fileName: "111.xlsx", mimeType: "" },
      { customFontUrl: "/fonts" },
    );
    const load1Assert = expect(load1).rejects.toThrow(/superseded/i);
    await firstFontStarted;
    await adapter.load(
      { bytes: makeXlsx("222"), fileName: "222.xlsx", mimeType: "" },
      { customFontUrl: "/fonts" },
    );
    resolveFirstFont?.();
    await load1Assert;
    const pageText = await adapter.getPageText(0);
    expect(pageText.fullText).toContain("222");
    expect(pageText.fullText).not.toContain("111");
  });
});
