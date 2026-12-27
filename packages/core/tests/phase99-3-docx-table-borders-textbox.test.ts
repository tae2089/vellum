import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../src/adapters/docx/docx-layout.js";
import { extractShapeFromRun } from "../src/adapters/docx/docx-notes.js";
import { parseDocxArchive } from "../src/adapters/docx/docx-parser.js";
import { exportDocxLayoutToPdf } from "../src/adapters/docx/docx-pdf-export.js";
import { renderDocxPageToCanvas } from "../src/adapters/docx/docx-renderer.js";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { parseDocxTable } from "../src/adapters/docx/docx-table-parser.js";
import { DEFAULT_RUN_STYLE, type DocxBlock } from "../src/adapters/docx/docx-types.js";

const enc = new TextEncoder();
function makeZip(entries: Array<{ name: string; data: string }>): Uint8Array {
  return buildStoredZip(entries.map((e) => ({ name: e.name, data: enc.encode(e.data) })));
}

function parseSimplePara(pXml: string): DocxBlock[] {
  const texts = [...pXml.matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g)].map((m) => m[1] ?? "");
  return [
    {
      kind: "paragraph",
      runs: texts.map((text) => ({ text, style: { ...DEFAULT_RUN_STYLE } })),
      headingLevel: null,
      align: "left",
      indentLeft: 0,
      spaceBefore: 0,
      spaceAfter: 0,
    },
  ];
}

function makeMockCanvas(width = 612, height = 792) {
  const strokes: Array<{
    strokeStyle: string;
    lineWidth: number;
    dash: number[];
    ops: string[];
  }> = [];
  const transforms: string[] = [];
  let curDash: number[] = [];
  let curOps: string[] = [];
  const ctx = {
    fillStyle: "",
    strokeStyle: "#000000",
    lineWidth: 1,
    font: "",
    textBaseline: "top",
    textAlign: "left",
    globalAlpha: 1,
    save: () => transforms.push("save"),
    restore: () => transforms.push("restore"),
    translate: (x: number, y: number) =>
      transforms.push(`translate(${x.toFixed(1)},${y.toFixed(1)})`),
    rotate: (rad: number) => transforms.push(`rotate(${rad.toFixed(3)})`),
    scale: () => {},
    beginPath: () => {
      curOps = [];
    },
    rect: (x: number, y: number, w: number, h: number) => curOps.push(`rect(${x},${y},${w},${h})`),
    clip: () => transforms.push("clip"),
    moveTo: (x: number, y: number) => curOps.push(`M${x.toFixed(1)},${y.toFixed(1)}`),
    lineTo: (x: number, y: number) => curOps.push(`L${x.toFixed(1)},${y.toFixed(1)}`),
    setLineDash: (d: number[]) => {
      curDash = [...d];
    },
    stroke: () => {
      strokes.push({
        strokeStyle: String(ctx.strokeStyle),
        lineWidth: ctx.lineWidth,
        dash: [...curDash],
        ops: [...curOps],
      });
    },
    strokeRect: (x: number, y: number, w: number, h: number) => {
      strokes.push({
        strokeStyle: String(ctx.strokeStyle),
        lineWidth: ctx.lineWidth,
        dash: [...curDash],
        ops: [`strokeRect(${x},${y},${w},${h})`],
      });
    },
    fillRect: () => {},
    fillText: () => {},
    fill: () => {},
    measureText: (t: string) => ({ width: t.length * 6 }),
  };
  const canvas = {
    width,
    height,
    style: { width: "", height: "" },
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;
  return { canvas, strokes, transforms };
}

function docZip(
  bodyInner: string,
  sectPr = `<w:pgSz w:w="11900" w:h="16840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>`,
) {
  return makeZip([
    {
      name: "word/document.xml",
      data: `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:v="urn:schemas-microsoft-com:vml"><w:body>${bodyInner}<w:sectPr>${sectPr}</w:sectPr></w:body></w:document>`,
    },
  ]);
}

describe("Phase 99-3: DOCX table borders, vertical text, alignment, row height, gridBefore, tblInd, tblpPr, textbox tables", () => {
  it("#1463: suppresses none/nil borders on both canvas and PDF, applies center jc, 100pt trHeight, and gridBefore", async () => {
    const zip = docZip(`
      <w:tbl>
        <w:tblPr>
          <w:jc w:val="center"/>
          <w:tblBorders>
            <w:top w:val="none"/><w:bottom w:val="nil"/>
            <w:left w:val="none"/><w:right w:val="nil"/>
            <w:insideH w:val="none"/><w:insideV w:val="nil"/>
          </w:tblBorders>
        </w:tblPr>
        <w:tblGrid>
          <w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/>
        </w:tblGrid>
        <w:tr>
          <w:trPr><w:trHeight w:val="2000"/></w:trPr>
          <w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>C</w:t></w:r></w:p></w:tc>
        </w:tr>
        <w:tr>
          <w:trPr><w:gridBefore w:val="2"/></w:trPr>
          <w:tc><w:p><w:r><w:t>합계</w:t></w:r></w:p></w:tc>
        </w:tr>
      </w:tbl>
    `);
    const doc = await parseDocxArchive(zip, "issue-1463.docx");
    const layout = layoutDocxDocument(doc);
    const page = layout.pages[0];
    if (!page) throw new Error("missing page 0");
    expect(page.cells.length).toBe(4);

    // Table width = 300pt inside contentWidth = 595 - 144 = 451pt -> centered x = 72 + 75.5 = 147.5
    const expectedTableX = 72 + (451 - 300) / 2;
    expect(page.cells[0]?.x).toBeCloseTo(expectedTableX, 1);
    expect(page.cells[0]?.height).toBeCloseTo(100, 1);
    // gridBefore="2" shifts 합계 cell by 2 * 100pt = 200pt
    expect(page.cells[3]?.x).toBeCloseTo(expectedTableX + 200, 1);

    // Canvas must emit ZERO stroke operations for none/nil borders
    const mock = makeMockCanvas(595, 842);
    await renderDocxPageToCanvas(page, doc, 1, mock.canvas, { scale: 1 }, new Map());
    expect(mock.strokes).toHaveLength(0);

    // PDF export must emit ZERO stroke rectangle / border line ops
    const pdfBytes = await exportDocxLayoutToPdf(layout.pages, doc);
    const pdfText = new TextDecoder("latin1").decode(pdfBytes);
    expect(pdfText).not.toMatch(/0\.796 0\.835 0\.882 RG/);
    expect(pdfText).not.toMatch(/\bre S\b/);
    expect(pdfText).not.toMatch(/\bl S\b/);
  });

  it("#1584: applies per-side border color/width/style overriding tblBorders and renders btLr/tbRl vertical text", async () => {
    const zip = docZip(`
      <w:tbl>
        <w:tblPr>
          <w:tblBorders>
            <w:top w:val="single" w:sz="4" w:color="94A3B8"/>
            <w:bottom w:val="single" w:sz="4" w:color="94A3B8"/>
            <w:left w:val="single" w:sz="4" w:color="94A3B8"/>
            <w:right w:val="single" w:sz="4" w:color="94A3B8"/>
            <w:insideH w:val="single" w:sz="4" w:color="94A3B8"/>
            <w:insideV w:val="single" w:sz="4" w:color="94A3B8"/>
          </w:tblBorders>
        </w:tblPr>
        <w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="1200"/><w:gridCol w:w="1200"/></w:tblGrid>
        <w:tr>
          <w:trPr><w:trHeight w:val="1800" w:hRule="exact"/></w:trPr>
          <w:tc>
            <w:tcPr>
              <w:tcBorders>
                <w:top w:val="single" w:sz="24" w:color="FF0000"/>
                <w:bottom w:val="dashed" w:sz="12" w:color="0000FF"/>
                <w:left w:val="double" w:sz="16" w:color="00AA00"/>
                <w:right w:val="none"/>
              </w:tcBorders>
            </w:tcPr>
            <w:p><w:r><w:t>RedTop</w:t></w:r></w:p>
          </w:tc>
          <w:tc>
            <w:tcPr><w:textDirection w:val="btLr"/></w:tcPr>
            <w:p><w:r><w:t>세로제목</w:t></w:r></w:p>
          </w:tc>
          <w:tc>
            <w:tcPr><w:textDirection w:val="tbRl"/></w:tcPr>
            <w:p><w:r><w:t>TopDown</w:t></w:r></w:p>
          </w:tc>
        </w:tr>
      </w:tbl>
    `);
    const doc = await parseDocxArchive(zip, "issue-1584.docx");
    const layout = layoutDocxDocument(doc);
    const page = layout.pages[0];
    if (!page) throw new Error("missing page 0");
    const [styledCell, btLrCell, tbRlCell] = page.cells;

    expect(styledCell?.borders?.top).toEqual({ style: "single", color: "#ff0000", sizePt: 3 });
    expect(styledCell?.borders?.bottom).toEqual({ style: "dashed", color: "#0000ff", sizePt: 1.5 });
    expect(styledCell?.borders?.left).toEqual({ style: "double", color: "#00aa00", sizePt: 2 });
    expect(styledCell?.borders?.right?.style).toBe("none");

    // Vertical text cells stay on 1 line instead of breaking per character inside narrow columns
    expect(btLrCell?.textDirection).toBe("btLr");
    expect(btLrCell?.lines).toHaveLength(1);
    expect(tbRlCell?.textDirection).toBe("tbRl");
    expect(tbRlCell?.lines).toHaveLength(1);

    const mock = makeMockCanvas(595, 842);
    await renderDocxPageToCanvas(page, doc, 1, mock.canvas, { scale: 1 }, new Map());
    expect(mock.strokes.some((s) => s.strokeStyle === "#ff0000" && s.lineWidth === 3)).toBe(true);
    expect(mock.strokes.some((s) => s.strokeStyle === "#0000ff" && s.dash.length === 2)).toBe(true);
    expect(mock.strokes.some((s) => s.strokeStyle === "#00aa00")).toBe(true);
    expect(mock.transforms.some((t) => t === "rotate(-1.571)")).toBe(true);
    expect(mock.transforms.some((t) => t === "rotate(1.571)")).toBe(true);

    const pdfBytes = await exportDocxLayoutToPdf(layout.pages, doc);
    const pdfText = new TextDecoder("latin1").decode(pdfBytes);
    expect(pdfText).toContain("1.000 0.000 0.000 RG 3.00 w");
    expect(pdfText).toContain("0 1 -1 0");
    expect(pdfText).toContain("0 -1 1 0");
  });

  it("#1706: applies w:tblInd and positions w:tblpPr floating table without pushing or overlapping body text", async () => {
    const zip = docZip(`
      <w:tbl>
        <w:tblPr><w:tblInd w:w="1440" w:type="dxa"/></w:tblPr>
        <w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>
        <w:tr><w:tc><w:p><w:r><w:t>Indented</w:t></w:r></w:p></w:tc></w:tr>
      </w:tbl>
      <w:tbl>
        <w:tblPr>
          <w:tblpPr w:tblpX="7200" w:tblpY="7200" w:horzAnchor="page" w:vertAnchor="page"/>
        </w:tblPr>
        <w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>
        <w:tr><w:trPr><w:trHeight w:val="1200"/></w:trPr><w:tc><w:p><w:r><w:t>Floating</w:t></w:r></w:p></w:tc></w:tr>
      </w:tbl>
      <w:p><w:r><w:t>Body stays near top instead of jumping below floating table</w:t></w:r></w:p>
    `);
    const doc = await parseDocxArchive(zip, "issue-1706.docx");
    const layout = layoutDocxDocument(doc);
    const page = layout.pages[0];
    if (!page) throw new Error("missing page 0");
    const indentedCell = page.cells[0];
    const floatingCell = page.cells[1];

    // Indented table starts at marginLeft(72) + tblInd(72) = 144
    expect(indentedCell?.x).toBeCloseTo(144, 1);
    // Floating table sits at exact page coords (360, 360)
    expect(floatingCell?.x).toBeCloseTo(360, 1);
    expect(floatingCell?.y).toBeCloseTo(360, 1);
    // Body paragraph immediately follows indented table (well above y=360)
    const bodyLine = page.lines.find((l) => l.runs.some((r) => r.text.includes("Body stays")));
    expect(bodyLine).toBeDefined();
    expect(bodyLine?.y).toBeLessThan(150);

    // Floating table wrap-avoidance: paragraph placed at y=360 wraps to the left of x=354
    const parsedOverlap = parseDocxTable(
      `<w:tbl><w:tblPr><w:tblpPr w:tblpX="7200" w:tblpY="2000" w:horzAnchor="page" w:vertAnchor="page"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="1200"/></w:trPr><w:tc><w:p><w:r><w:t>Float2</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
      parseSimplePara,
    );
    const wrapLayout = layoutDocxDocument({
      title: "wrap",
      pageSetup: {
        widthPt: 595,
        heightPt: 842,
        marginTop: 72,
        marginRight: 72,
        marginBottom: 72,
        marginLeft: 72,
      },
      blocks: [
        parsedOverlap,
        {
          kind: "paragraph",
          runs: [
            {
              text: "This long body line overlaps the vertical band of the floating table on the right side and must avoid covering it cleanly.",
              style: { ...DEFAULT_RUN_STYLE },
            },
          ],
          headingLevel: null,
          align: "left",
          indentLeft: 0,
          spaceBefore: 28,
          spaceAfter: 6,
        },
      ],
      headerText: "",
      footerText: "",
      media: new Map(),
      comments: [],
    });
    const wrapPage = wrapLayout.pages[0];
    const fCell = wrapPage?.cells[0];
    if (!wrapPage || !fCell) throw new Error("missing wrap float cell");
    const wrappedLines = wrapPage.lines.filter(
      (l) => l.y >= 96 && l.y <= 165 && l.runs.some((r) => r.text.includes("long")),
    );
    expect(wrappedLines.length).toBeGreaterThan(0);
    for (const line of wrappedLines) {
      expect(line.x + line.width).toBeLessThanOrEqual(fCell.x);
    }
  });

  it("#1465: keeps textbox text and nested table in original order, each rendered exactly once", async () => {
    const zip = docZip(`
      <w:p>
        <w:r>
          <mc:AlternateContent>
            <mc:Choice Requires="wps">
              <w:drawing><wp:inline>
                <a:graphic><a:graphicData><wps:wsp>
                  <a:prstGeom prst="rect"/>
                  <wps:txbx><w:txbxContent>
                    <w:p><w:r><w:t>상자 머릿말</w:t></w:r></w:p>
                    <w:tbl>
                      <w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid>
                      <w:tr><w:tc><w:p><w:r><w:t>표 셀 내용</w:t></w:r></w:p></w:tc></w:tr>
                    </w:tbl>
                    <w:p><w:r><w:t>상자 꼬릿말</w:t></w:r></w:p>
                  </w:txbxContent></wps:txbx>
                </wps:wsp></a:graphicData></a:graphic>
              </wp:inline></w:drawing>
            </mc:Choice>
            <mc:Fallback>
              <w:pict><v:shape><v:textbox><w:txbxContent>
                <w:p><w:r><w:t>상자 머릿말</w:t></w:r></w:p>
                <w:tbl>
                  <w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid>
                  <w:tr><w:tc><w:p><w:r><w:t>표 셀 내용</w:t></w:r></w:p></w:tc></w:tr>
                </w:tbl>
                <w:p><w:r><w:t>상자 꼬릿말</w:t></w:r></w:p>
              </w:txbxContent></v:textbox></v:shape></w:pict>
            </mc:Fallback>
          </mc:AlternateContent>
        </w:r>
      </w:p>
    `);
    const doc = await parseDocxArchive(zip, "issue-1465.docx");
    expect(doc.blocks.map((b) => b.kind)).toEqual(["paragraph", "table", "paragraph"]);
    const [p0, t1, p2] = doc.blocks;
    expect(p0?.kind === "paragraph" && p0.runs.map((r) => r.text).join("")).toBe("상자 머릿말");
    expect(
      t1?.kind === "table" && t1.rows[0]?.[0]?.paragraphs[0]?.runs.map((r) => r.text).join(""),
    ).toBe("표 셀 내용");
    expect(p2?.kind === "paragraph" && p2.runs.map((r) => r.text).join("")).toBe("상자 꼬릿말");

    const layout = layoutDocxDocument(doc);
    const fullText = layout.pages[0]?.fullText ?? "";
    expect(fullText.match(/표 셀 내용/g)).toHaveLength(1);
    expect(fullText.match(/상자 머릿말/g)).toHaveLength(1);
    expect(fullText.match(/상자 꼬릿말/g)).toHaveLength(1);

    // Direct extractShapeFromRun excludes table text so standalone callers never duplicate cell text
    const shape = extractShapeFromRun(
      `<wps:wsp><a:prstGeom prst="rect"/><wps:txbx><w:txbxContent><w:p><w:r><w:t>Outside</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>InsideTable</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:txbxContent></wps:txbx></wps:wsp>`,
    );
    expect(shape?.text).toBe("Outside");
  });

  it("handles legacy VML textbox with table, right-aligned table, dotted border, and left-side floating wrap", async () => {
    const zip = docZip(`
      <w:tbl>
        <w:tblPr>
          <w:jc w:val="right"/>
          <w:tblBorders>
            <w:top w:val="dotted" w:sz="8" w:color="334155"/>
            <w:bottom w:val="single" w:sz="8" w:color="334155"/>
            <w:left w:val="single" w:sz="8" w:color="334155"/>
            <w:right w:val="single" w:sz="8" w:color="334155"/>
          </w:tblBorders>
        </w:tblPr>
        <w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>
        <w:tr><w:tc>
          <w:tcPr><w:tcBorders><w:bottom w:val="nil"/></w:tcBorders></w:tcPr>
          <w:p><w:r><w:t>Right</w:t></w:r></w:p>
        </w:tc></w:tr>
      </w:tbl>
      <w:p><w:r><w:t>Lead </w:t></w:r><w:r><w:pict><v:shape><v:textbox><w:txbxContent>
        <w:p><w:r><w:t>VML Header</w:t></w:r></w:p>
        <w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>VML Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
      </w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>
    `);
    const doc = await parseDocxArchive(zip, "edge-cases.docx");
    const layout = layoutDocxDocument(doc);
    const page0 = layout.pages[0];
    const rightCell = page0?.cells[0];
    // width=100pt right-aligned inside contentWidth=451pt -> x = 72 + 351 = 423
    expect(rightCell?.x).toBeCloseTo(423, 1);
    expect(rightCell?.borders?.top?.style).toBe("dotted");
    expect(rightCell?.borders?.bottom?.style).toBe("nil");

    const kinds = doc.blocks.map((b) => b.kind);
    expect(kinds).toEqual(["table", "paragraph", "paragraph", "table"]);
    expect(page0?.fullText.match(/VML Cell/g)).toHaveLength(1);
    expect(page0?.fullText.match(/VML Header/g)).toHaveLength(1);
  });
});
