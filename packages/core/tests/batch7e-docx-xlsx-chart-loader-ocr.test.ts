import { describe, expect, it } from "vitest";
import { applyDocxParagraphEdits, buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import {
  parseOoxmlChartXml,
  renderOoxmlChartToCanvas,
} from "../src/adapters/office-charts-omml.js";
import { parseXlsxArchive } from "../src/adapters/xlsx/xlsx-parser.js";
import { ProgressivePdfLoader } from "../src/progressive-pdf-loader.js";
import { LazyWasmOcrProvider } from "../src/searchable-pdf.js";

const enc = new TextEncoder();

function buildXlsx(files: Record<string, string>): Uint8Array {
  return buildStoredZip(
    Object.entries(files).map(([name, xml]) => ({ name, data: enc.encode(xml) })),
  );
}

describe("Batch 7e core regressions (#482, #485, #486, #487, #492, #493, #494, #496)", () => {
  it("#482 keeps balanced XML for text boxes, w:pPrChange, sole table cell paragraph, and sectPr", () => {
    // 1. Text box paragraph
    const txbx =
      "<w:body><w:p><w:r><w:t>Outer</w:t></w:r><w:pict><w:txbxContent><w:p><w:r><w:t>Box</w:t></w:r></w:p></w:txbxContent></w:pict></w:p><w:sectPr/></w:body>";
    const txbxOut = applyDocxParagraphEdits(txbx, [{ index: 0, text: "Updated" }]);
    expect(txbxOut).toContain(
      "<w:pict><w:txbxContent><w:p><w:r><w:t>Box</w:t></w:r></w:p></w:txbxContent></w:pict>",
    );
    expect(txbxOut).toContain("<w:t>Updated</w:t>");

    // 2. w:pPrChange nested w:pPr
    const pprChange =
      '<w:body><w:p><w:pPr><w:jc w:val="left"/><w:pPrChange w:id="1"><w:pPr><w:jc w:val="center"/></w:pPr></w:pPrChange></w:pPr><w:r><w:t>Old</w:t></w:r></w:p></w:body>';
    const pprOut = applyDocxParagraphEdits(pprChange, [{ index: 0, text: "New", align: "right" }]);
    expect(pprOut.match(/<w:pPr\b/g)?.length).toBe(pprOut.match(/<\/w:pPr>/g)?.length);
    expect(pprOut).toContain("</w:pPrChange></w:pPr>");

    // 3. Deleting sole paragraph inside table cell keeps empty <w:p>
    const cell =
      "<w:body><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Only</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body>";
    const cellOut = applyDocxParagraphEdits(cell, [{ index: 0, text: "", action: "delete" }]);
    expect(cellOut).not.toContain("<w:tc></w:tc>");
    expect(cellOut).toContain("<w:tc><w:p></w:p></w:tc>");

    // 4. Deleting paragraph with sectPr preserves sectPr
    const sect =
      '<w:body><w:p><w:pPr><w:sectPr><w:pgSz w:orient="landscape"/></w:sectPr></w:pPr><w:r><w:t>Break</w:t></w:r></w:p></w:body>';
    const sectOut = applyDocxParagraphEdits(sect, [{ index: 0, text: "", action: "delete" }]);
    expect(sectOut).toContain('<w:pgSz w:orient="landscape"/>');
    expect(sectOut).not.toContain("Break");
  });

  it("#485 & #486 format dates/percent/currency/floats, strip rPh, and skip hidden sheets/rows/cols", async () => {
    const xlsx = buildXlsx({
      "xl/workbook.xml":
        '<workbook><sheets><sheet name="Visible" r:id="rId1"/><sheet name="Secret" state="hidden" r:id="rId2"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels":
        '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
      "xl/sharedStrings.xml":
        '<sst><si><t>東京</t><rPh sb="0" eb="2"><t>トウキョウ</t></rPh></si></sst>',
      "xl/styles.xml":
        '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="₩#,##0"/></numFmts><fonts><font/></fonts><fills><fill/></fills><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="10"/><xf numFmtId="164"/></cellXfs></styleSheet>',
      "xl/worksheets/sheet1.xml":
        '<worksheet><cols><col min="5" max="5" hidden="1"/></cols><sheetData><row r="1"><c r="A1" s="1"><v>45292</v></c><c r="B1" s="2"><v>0.153</v></c><c r="C1" s="3"><v>1250000</v></c><c r="D1" s="0"><v>0.30000000000000004</v></c><c r="E1" s="0"><v>999</v></c></row><row r="2"><c r="A2" t="s"><v>0</v></c></row><row r="3" hidden="1"><c r="A3" t="inlineStr"><is><t>HIDDEN_ROW</t></is></c></row></sheetData></worksheet>',
      "xl/worksheets/sheet2.xml":
        '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>SECRET_SHEET</t></is></c></row></sheetData></worksheet>',
    });

    const wb = await parseXlsxArchive(xlsx, "report.xlsx");
    expect(wb.sheets.map((s) => s.name)).toEqual(["Visible"]);
    expect(wb.hiddenSummary).toEqual({
      hiddenSheets: ["Secret"],
      hiddenRowCount: 1,
      hiddenColCount: 1,
    });
    const cells = wb.sheets[0]?.cells;
    expect(cells?.get("0:0")?.value).toBe("2024-01-01");
    expect(cells?.get("0:1")?.value).toBe("15.30%");
    expect(cells?.get("0:2")?.value).toBe("₩1,250,000");
    expect(cells?.get("0:3")?.value).toBe("0.3");
    expect(cells?.get("0:4")).toBeUndefined();
    expect(cells?.get("1:0")?.value).toBe("東京");
    expect(cells?.get("2:0")).toBeUndefined();
  });

  it("#487 renders negative bars below the 0 baseline and keeps line charts inside plot bounds", () => {
    const barXml =
      '<c:chartSpace><c:chart><c:plotArea><c:barChart><c:ser><c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>10</c:v></c:pt><c:pt idx="1"><c:v>-10</c:v></c:pt><c:pt idx="2"><c:v>5</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>';
    const rects: Array<{ y: number; h: number }> = [];
    const lines: Array<{ y: number }> = [];
    const ctx = {
      save() {},
      restore() {},
      fillRect: (_x: number, y: number, _w: number, h: number) => rects.push({ y, h }),
      strokeRect() {},
      beginPath() {},
      moveTo: (_x: number, y: number) => lines.push({ y }),
      lineTo: (_x: number, y: number) => lines.push({ y }),
      stroke() {},
      fillText() {},
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      textAlign: "left",
    } as unknown as CanvasRenderingContext2D;

    renderOoxmlChartToCanvas(ctx, parseOoxmlChartXml(barXml), {
      x: 0,
      y: 0,
      width: 200,
      height: 120,
    });
    // Background fillRect + 3 bar fillRects (positive, negative, positive) + legend swatch
    const bars = rects.slice(1, 4);
    expect(bars).toHaveLength(3);
    expect(bars[0]?.h ?? 0).toBeGreaterThan(0);
    expect(bars[1]?.h ?? 0).toBeGreaterThan(0);
    expect(bars[1]?.y ?? 0).toBeGreaterThan(bars[0]?.y ?? 0);

    const lineChart = parseOoxmlChartXml(barXml.replaceAll("barChart", "lineChart"));
    lines.length = 0;
    renderOoxmlChartToCanvas(ctx, lineChart, { x: 0, y: 0, width: 200, height: 120 });
    const plotTop = 12;
    const plotBottom = 104;
    for (const pt of lines) {
      expect(pt.y).toBeGreaterThanOrEqual(plotTop - 0.1);
      expect(pt.y).toBeLessThanOrEqual(plotBottom + 0.1);
    }
  });

  it("#492, #493, #494 handle clear()/re-init, strict EOF bounds, and 206 Content-Range validation", async () => {
    const data = new Uint8Array(2048);
    data.fill(65, 0, 1024); // 'A'
    data.fill(66, 1024, 2048); // 'B'

    // 200 full-GET path (#492)
    let mode: "200" | "206" | "bad206" = "200";
    const mockFetch: typeof fetch = async (_url, init) => {
      if (init?.method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: { "accept-ranges": "bytes", "content-length": "2048", etag: '"A"' },
        });
      }
      const range = (init?.headers as Record<string, string> | undefined)?.range ?? "";
      if (mode === "200") return new Response(data, { status: 200, headers: { etag: '"A"' } });
      const m = /bytes=(\d+)-(\d+)/.exec(range);
      const s = Number.parseInt(m?.[1] ?? "0", 10);
      const e = Number.parseInt(m?.[2] ?? "1023", 10);
      if (mode === "bad206" && s === 1024) {
        return new Response(data.subarray(0, 1024), {
          status: 206,
          headers: { "content-range": "bytes 0-1023/2048", etag: '"A"' },
        });
      }
      return new Response(data.subarray(s, e + 1), {
        status: 206,
        headers: { "content-range": `bytes ${s}-${e}/2048`, etag: '"A"' },
      });
    };

    const loader200 = new ProgressivePdfLoader({
      url: "https://example.test/doc.pdf",
      chunkSize: 1024,
      fetchImpl: mockFetch,
    });
    await loader200.init();
    expect(loader200.isRangeAvailable(0, 1)).toBe(true);
    loader200.clear();
    expect(loader200.getStats().fallbackLoaded).toBe(false);
    expect(loader200.isRangeAvailable(0, 1)).toBe(false);
    const reinit200 = await loader200.init();
    expect(reinit200.firstPageReady).toBe(true);
    expect(reinit200.loadedBytes).toBe(2048);

    // 206 range path (#492 + #493)
    mode = "206";
    const loader206 = new ProgressivePdfLoader({
      url: "https://example.test/doc.pdf",
      chunkSize: 1024,
      fetchImpl: mockFetch,
    });
    await loader206.init();
    await loader206.fetchRange(1024, 1024);
    expect(loader206.isRangeAvailable(2047, 1)).toBe(true);
    expect(loader206.isRangeAvailable(1024, 1024)).toBe(true);
    expect(loader206.isRangeAvailable(2048, 1)).toBe(false);
    expect(loader206.isRangeAvailable(2047, 2)).toBe(false);
    loader206.clear();
    expect(loader206.isRangeAvailable(0, 1)).toBe(false);
    const reinit206 = await loader206.init();
    expect(reinit206.firstPageReady).toBe(true);

    // Mismatched 206 Content-Range (#494)
    mode = "bad206";
    const loaderBad = new ProgressivePdfLoader({
      url: "https://example.test/doc.pdf",
      chunkSize: 1024,
      fetchImpl: mockFetch,
    });
    await loaderBad.init();
    await expect(loaderBad.fetchRange(1024, 1024)).rejects.toThrowError(/Content-Range/);
    expect(loaderBad.isRangeAvailable(1024, 1)).toBe(false);
  });

  it("#496 disposes both stale and active OCR runtimes without letting late init overwrite", async () => {
    const events: string[] = [];
    let resolveA: ((rt: { recognize: () => Promise<[]>; dispose: () => void }) => void) | null =
      null;
    let loadCount = 0;

    const provider = new LazyWasmOcrProvider({
      loadRuntime: () => {
        loadCount += 1;
        if (loadCount === 1) {
          return new Promise((resolve) => {
            resolveA = resolve;
          });
        }
        return Promise.resolve({
          recognize: async () => {
            events.push("rec:B");
            return [];
          },
          dispose: () => {
            events.push("dispose:B");
          },
        });
      },
    });

    const dummyInput = {
      pageIndex: 0,
      imageData: { width: 1, height: 1, data: new Uint8ClampedArray(4) } as ImageData,
    };
    const pA = provider.recognizePage(dummyInput);
    provider.dispose();
    await provider.recognizePage(dummyInput);
    resolveA?.({
      recognize: async () => {
        events.push("rec:A");
        return [];
      },
      dispose: () => {
        events.push("dispose:A");
      },
    });
    await expect(pA).rejects.toThrowError(/disposed/i);
    provider.dispose();
    expect(events).toEqual(["rec:B", "dispose:A", "dispose:B"]);
  });
});
