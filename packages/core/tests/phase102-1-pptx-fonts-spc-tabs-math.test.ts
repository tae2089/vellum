import { describe, expect, it } from "vitest";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import {
  buildPptxFontStack,
  resolvePptxGenericFamily,
} from "../src/adapters/pptx/pptx-font-utils.js";
import { parsePptxArchive } from "../src/adapters/pptx/pptx-parser.js";
import { renderPptxSlideToCanvas } from "../src/adapters/pptx/pptx-renderer.js";
import { parsePptxParagraph } from "../src/adapters/pptx/pptx-text-parse.js";
import { buildPptxTextStyleCascade } from "../src/adapters/pptx/pptx-text-styles.js";
import { getThemeFontScheme, parseThemeColors } from "../src/adapters/pptx/pptx-theme.js";
import type { PptxTextBox } from "../src/adapters/pptx/pptx-types.js";
import { layoutPptxTextBoxLines } from "../src/adapters/pptx/pptx-wrap.js";

const enc = new TextEncoder();

function buildPptx(files: Readonly<Record<string, string>>): Uint8Array {
  return buildStoredZip(
    Object.entries(files).map(([name, body]) => ({ name, data: enc.encode(body) })),
  );
}

interface RecordedFillText {
  text: string;
  x: number;
  y: number;
  font: string;
  fillStyle: string;
}

function makeFakeCanvas() {
  const fillTexts: RecordedFillText[] = [];
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textBaseline: "alphabetic",
    textAlign: "left",
    globalAlpha: 1,
    save: () => {},
    restore: () => {},
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    rect: () => {},
    ellipse: () => {},
    roundRect: () => {},
    fill: () => {},
    stroke: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    measureText: (text: string) => ({ width: [...text].length * 6 }),
    fillText: (text: string, x: number, y: number) => {
      fillTexts.push({ text, x, y, font: ctx.font, fillStyle: ctx.fillStyle });
    },
  };
  const canvas = {
    style: { width: "", height: "" },
    width: 0,
    height: 0,
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;
  return { canvas, fillTexts };
}

describe("Phase 102-1 PPTX fonts, letter spacing, direct text color, tab stops, and math", () => {
  it("#1677 resolves latin/ea/cs fonts, theme fontScheme cascade, and generic fallback families", async () => {
    expect(resolvePptxGenericFamily("Courier New")).toBe("monospace");
    expect(resolvePptxGenericFamily("Consolas")).toBe("monospace");
    expect(resolvePptxGenericFamily("Batang")).toBe("serif");
    expect(resolvePptxGenericFamily("바탕")).toBe("serif");
    expect(resolvePptxGenericFamily("Georgia")).toBe("serif");
    expect(resolvePptxGenericFamily("Times New Roman")).toBe("serif");
    expect(resolvePptxGenericFamily("Arial")).toBe("sans-serif");
    expect(resolvePptxGenericFamily("Noto Sans KR")).toBe("sans-serif");

    expect(buildPptxFontStack("Courier New", "Batang", "Hello")).toBe(
      '"Courier New", "Batang", monospace',
    );
    expect(buildPptxFontStack("Courier New", "Batang", "한글 바탕")).toBe(
      '"Batang", "Courier New", serif',
    );
    expect(buildPptxFontStack("Courier New", undefined, "code", '"CustomSans", sans-serif')).toBe(
      '"Courier New", monospace',
    );

    const pptx = buildPptx({
      "ppt/presentation.xml": `<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/></Relationships>`,
      "ppt/slides/_rels/slide1.xml.rels": `<Relationships><Relationship Id="rL" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`,
      "ppt/slideLayouts/_rels/slideLayout1.xml.rels": `<Relationships><Relationship Id="rM" Target="../slideMasters/slideMaster1.xml"/></Relationships>`,
      "ppt/slideMasters/_rels/slideMaster1.xml.rels": `<Relationships><Relationship Id="rT" Target="../theme/theme1.xml"/></Relationships>`,
      "ppt/theme/theme1.xml": `<a:theme><a:themeElements>
        <a:clrScheme name="T"><a:dk1><a:srgbClr val="111111"/></a:dk1></a:clrScheme>
        <a:fontScheme name="F">
          <a:majorFont><a:latin typeface="Georgia"/><a:ea typeface="Batang"/></a:majorFont>
          <a:minorFont><a:latin typeface="Arial"/><a:ea typeface="Malgun Gothic"/></a:minorFont>
        </a:fontScheme>
      </a:themeElements></a:theme>`,
      "ppt/slideMasters/slideMaster1.xml": `<p:sldMaster><p:txStyles>
        <p:titleStyle><a:lvl1pPr><a:defRPr sz="2800"><a:latin typeface="+mj-lt"/><a:ea typeface="+mj-ea"/></a:defRPr></a:lvl1pPr></p:titleStyle>
        <p:bodyStyle><a:lvl1pPr><a:defRPr sz="1600"><a:latin typeface="Verdana"/></a:defRPr></a:lvl1pPr></p:bodyStyle>
      </p:txStyles></p:sldMaster>`,
      "ppt/slideLayouts/slideLayout1.xml": `<p:sldLayout><p:cSld><p:spTree/></p:cSld></p:sldLayout>`,
      "ppt/slides/slide1.xml": `<p:sld><p:cSld><p:spTree>
        <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="254000" y="254000"/><a:ext cx="6350000" cy="635000"/></a:xfrm></p:spPr>
          <p:txBody><a:p><a:r><a:rPr sz="2800"/><a:t>Theme Title</a:t></a:r></a:p></p:txBody>
        </p:sp>
        <p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="254000" y="1016000"/><a:ext cx="6350000" cy="635000"/></a:xfrm></p:spPr>
          <p:txBody><a:p><a:r><a:rPr sz="1600"/><a:t>Master Body</a:t></a:r></a:p></p:txBody>
        </p:sp>
        <p:sp>
          <p:spPr><a:xfrm><a:off x="254000" y="1778000"/><a:ext cx="6350000" cy="635000"/></a:xfrm></p:spPr>
          <p:txBody><a:p>
            <a:r><a:rPr sz="1400"><a:latin typeface="Courier New"/><a:ea typeface="Batang"/><a:cs typeface="Noto Sans Arabic"/></a:rPr><a:t>const x = 1;</a:t></a:r>
            <a:r><a:rPr sz="1400"><a:latin typeface="Courier New"/><a:ea typeface="Batang"/></a:rPr><a:t>바탕글</a:t></a:r>
          </a:p></p:txBody>
        </p:sp>
      </p:spTree></p:cSld></p:sld>`,
    });

    const pres = await parsePptxArchive(pptx, "fonts.pptx");
    const slide = pres.slides[0];
    expect(slide).toBeDefined();
    expect(slide?.textBoxes[0]?.paragraphs[0]?.runs?.[0]).toMatchObject({
      fontFamily: "Georgia",
      eastAsiaFont: "Batang",
    });
    expect(slide?.textBoxes[1]?.paragraphs[0]?.runs?.[0]).toMatchObject({
      fontFamily: "Verdana",
    });
    expect(slide?.textBoxes[2]?.paragraphs[0]?.runs?.[0]).toMatchObject({
      fontFamily: "Courier New",
      eastAsiaFont: "Batang",
      csFont: "Noto Sans Arabic",
    });

    const { canvas, fillTexts } = makeFakeCanvas();
    if (!slide) throw new Error("expected slide 0");
    await renderPptxSlideToCanvas(slide, pres, canvas, { scale: 1 }, new Map());
    expect(fillTexts.find((f) => f.text === "Theme Title")?.font).toContain('"Georgia"');
    expect(fillTexts.find((f) => f.text === "Theme Title")?.font).toContain("serif");
    expect(fillTexts.find((f) => f.text === "Master Body")?.font).toContain('"Verdana"');
    expect(fillTexts.find((f) => f.text === "const x = 1;")?.font).toContain('"Courier New"');
    expect(fillTexts.find((f) => f.text === "const x = 1;")?.font).toContain("monospace");
    expect(fillTexts.find((f) => f.text === "바탕글")?.font).toContain('"Batang"');
    expect(fillTexts.find((f) => f.text === "바탕글")?.font).toContain("serif");

    const theme = parseThemeColors(
      `<a:theme><a:fontScheme><a:majorFont><a:latin typeface="Georgia"/></a:majorFont></a:fontScheme></a:theme>`,
    );
    expect(getThemeFontScheme(theme)?.major.latin).toBe("Georgia");
  });

  it("#1671 parses spc letter spacing and applies it in both line-wrapping width measurement and rendering", async () => {
    const theme = parseThemeColors("<a:theme/>");
    const wide = parsePptxParagraph(
      '<a:r><a:rPr sz="1600" spc="600"/><a:t>WIDE</a:t></a:r>',
      theme,
      1,
      new Map(),
    );
    const tight = parsePptxParagraph(
      '<a:r><a:rPr sz="1600" spc="-100"/><a:t>TIGHT</a:t></a:r>',
      theme,
      1,
      new Map(),
    );
    const scaled = parsePptxParagraph(
      '<a:r><a:rPr sz="1600" spc="400"/><a:t>SCALED</a:t></a:r>',
      theme,
      1,
      new Map(),
      undefined,
      0.5,
    );
    expect(wide?.runs?.[0]?.letterSpacingPt).toBe(6);
    expect(tight?.runs?.[0]?.letterSpacingPt).toBe(-1);
    expect(scaled?.runs?.[0]?.letterSpacingPt).toBe(2);

    const charW = (t: string) => [...t].length * 6;
    const makeBox = (spc?: number): PptxTextBox => ({
      x: 0,
      y: 0,
      width: 110,
      height: 120,
      insets: { left: 0, top: 0, right: 0, bottom: 0 },
      paragraphs: [
        {
          text: "ABCDEFGH",
          fontSize: 12,
          bold: false,
          color: "#000000",
          align: "left",
          runs: [
            {
              text: "ABCDEFGH",
              fontSize: 12,
              bold: false,
              color: "#000000",
              ...(spc !== undefined ? { letterSpacingPt: spc } : {}),
            },
          ],
        },
      ],
    });
    // Without spacing: 8 * 6 = 48 <= 110 (1 line)
    // With spc=6: 8 * (6 + 6) = 96; with spc=10: 8 * (6 + 10) = 128 > 110 (wraps to 2 lines!)
    const normalLines = layoutPptxTextBoxLines(makeBox(), charW);
    const spacedLines = layoutPptxTextBoxLines(makeBox(10), charW);
    const tightLines = layoutPptxTextBoxLines(makeBox(-1), charW);
    expect(normalLines).toHaveLength(1);
    expect(normalLines[0]?.width).toBe(48);
    expect(spacedLines.length).toBeGreaterThan(1);
    expect(tightLines[0]?.width).toBe(40);

    const { canvas, fillTexts } = makeFakeCanvas();
    const wideBox: PptxTextBox = { ...makeBox(6), width: 300 };
    await renderPptxSlideToCanvas(
      {
        slideIndex: 0,
        title: "Spc",
        backgroundColor: "#ffffff",
        textBoxes: [wideBox],
        images: [],
        tables: [],
      },
      {
        title: "Spc",
        slideWidthPt: 400,
        slideHeightPt: 200,
        slides: [],
        media: new Map(),
      },
      canvas,
      { scale: 1 },
      new Map(),
    );
    expect(fillTexts.map((f) => f.text)).toEqual(["A", "B", "C", "D", "E", "F", "G", "H"]);
    expect((fillTexts[1]?.x ?? 0) - (fillTexts[0]?.x ?? 0)).toBeCloseTo(12, 4);
  });

  it("#1672 reads only direct-child fill colors and ignores outline, shadow, glow, and underline colors", () => {
    const theme = parseThemeColors("<a:theme/>");
    const outlineAndFill = parsePptxParagraph(
      `<a:r><a:rPr sz="1800">
        <a:ln><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:ln>
        <a:solidFill><a:srgbClr val="00FF00"/></a:solidFill>
      </a:rPr><a:t>GreenText</a:t></a:r>`,
      theme,
      1,
      new Map(),
    );
    expect(outlineAndFill?.runs?.[0]?.color).toBe("#00ff00");

    const shadowOnly = parsePptxParagraph(
      `<a:r><a:rPr sz="1800">
        <a:effectLst><a:outerShdw><a:srgbClr val="0000FF"/></a:outerShdw></a:effectLst>
      </a:rPr><a:t>DefaultText</a:t></a:r>`,
      theme,
      1,
      new Map(),
    );
    expect(shadowOnly?.runs?.[0]?.color).toBe("#0f172a");

    const glowAndHighlight = parsePptxParagraph(
      `<a:r><a:rPr sz="1800">
        <a:glow><a:srgbClr val="FF00FF"/></a:glow>
        <a:uLn><a:solidFill><a:srgbClr val="112233"/></a:solidFill></a:uLn>
        <a:highlight><a:srgbClr val="FFFF00"/></a:highlight>
      </a:rPr><a:t>GlowHL</a:t></a:r>`,
      theme,
      1,
      new Map(),
    );
    expect(glowAndHighlight?.runs?.[0]?.color).toBe("#0f172a");
    expect(glowAndHighlight?.runs?.[0]?.highlightColor).toBe("#ffff00");

    const cascade = buildPptxTextStyleCascade(
      "",
      `<p:sldMaster><p:txStyles><p:bodyStyle><a:lvl1pPr><a:defRPr sz="1600">
        <a:ln><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:ln>
      </a:defRPr></a:lvl1pPr></p:bodyStyle></p:txStyles></p:sldMaster>`,
      "",
      theme,
    );
    expect(cascade.bodyLevels.get(0)?.color).toBeUndefined();
  });

  it("#1680 parses a:tabLst stops (l/ctr/r/dec) with default interval fallback and never passes raw tab to fillText", async () => {
    const theme = parseThemeColors("<a:theme/>");
    // 2540000 EMU = 200pt, 1270000 EMU = 100pt
    const p = parsePptxParagraph(
      `<a:pPr>
        <a:tabLst>
          <a:tab pos="2540000" algn="r"/>
          <a:tab pos="1270000" algn="ctr"/>
        </a:tabLst>
      </a:pPr>
      <a:r><a:rPr sz="1200"/><a:t>Name\tMid\tPrice</a:t></a:r>`,
      theme,
      1,
      new Map(),
    );
    expect(p?.tabStops).toEqual([
      { posPt: 100, align: "ctr" },
      { posPt: 200, align: "r" },
    ]);

    const box: PptxTextBox = {
      x: 20,
      y: 20,
      width: 300,
      height: 120,
      insets: { left: 10, top: 10, right: 10, bottom: 10 },
      paragraphs: p ? [p] : [],
    };
    const measurer = (t: string) => [...t].length * 6;
    const lines = layoutPptxTextBoxLines(box, measurer);
    expect(lines).toHaveLength(1);
    const runs = lines[0]?.runs ?? [];
    expect(runs.some((r) => r.text.includes("\t"))).toBe(false);
    // "Name" (24pt) at x=0, "Mid" (18pt) centered at 100 -> x=91, "Price" (30pt) right-aligned at 200 -> x=170
    expect(runs.find((r) => r.text === "Name")?.x).toBeCloseTo(0, 4);
    expect(runs.find((r) => r.text === "Mid")?.x).toBeCloseTo(91, 4);
    expect(runs.find((r) => r.text === "Price")?.x).toBeCloseTo(170, 4);

    // Default tab interval fallback (72pt) when no tabLst is provided
    const pDefault = parsePptxParagraph(
      '<a:r><a:rPr sz="1200"/><a:t>A\tB</a:t></a:r>',
      theme,
      1,
      new Map(),
    );
    const defaultLines = layoutPptxTextBoxLines(
      { ...box, paragraphs: pDefault ? [pDefault] : [] },
      measurer,
    );
    expect(defaultLines[0]?.runs.find((r) => r.text === "B")?.x).toBeCloseTo(72, 4);

    const { canvas, fillTexts } = makeFakeCanvas();
    await renderPptxSlideToCanvas(
      {
        slideIndex: 0,
        title: "Tabs",
        backgroundColor: "#ffffff",
        textBoxes: [box],
        images: [],
        tables: [],
      },
      {
        title: "Tabs",
        slideWidthPt: 400,
        slideHeightPt: 200,
        slides: [],
        media: new Map(),
      },
      canvas,
      { scale: 1 },
      new Map(),
    );
    expect(fillTexts.some((f) => f.text.includes("\t"))).toBe(false);
    expect(fillTexts.find((f) => f.text === "Price")?.x).toBeCloseTo(30 + 170, 4);
  });

  it("#1679 extracts mc:AlternateContent/a14:m math text and falls back to mc:Fallback with warning", async () => {
    const pptx = buildPptx({
      "ppt/presentation.xml": `<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/></Relationships>`,
      "ppt/slides/slide1.xml": `<p:sld><p:cSld><p:spTree>
        <p:sp>
          <p:spPr><a:xfrm><a:off x="254000" y="254000"/><a:ext cx="6350000" cy="1905000"/></a:xfrm></p:spPr>
          <p:txBody>
            <a:p>
              <mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">
                <mc:Choice Requires="a14">
                  <a14:m><m:oMathPara><m:oMath><m:r><m:t>x=1</m:t></m:r></m:oMath></m:oMathPara></a14:m>
                </mc:Choice>
                <mc:Fallback><a:r><a:t>x equals 1</a:t></a:r></mc:Fallback>
              </mc:AlternateContent>
            </a:p>
            <a:p>
              <mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">
                <mc:Choice Requires="a14">
                  <a14:m><m:oMathPara><m:oMath><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f></m:oMath></m:oMathPara></a14:m>
                </mc:Choice>
                <mc:Fallback><a:r><a:t>a over b</a:t></a:r></mc:Fallback>
              </mc:AlternateContent>
            </a:p>
            <a:p>
              <mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">
                <mc:Choice Requires="a14">
                  <a14:m><m:oMathPara><m:oMath><m:m><m:mr/></m:m></m:oMath></m:oMathPara></a14:m>
                </mc:Choice>
                <mc:Fallback><a:r><a:rPr sz="1200"><a:solidFill><a:srgbClr val="92400E"/></a:solidFill></a:rPr><a:t>Fallback Matrix</a:t></a:r></mc:Fallback>
              </mc:AlternateContent>
            </a:p>
          </p:txBody>
        </p:sp>
      </p:spTree></p:cSld></p:sld>`,
    });

    const pres = await parsePptxArchive(pptx, "math.pptx");
    const slide = pres.slides[0];
    const paras = slide?.textBoxes[0]?.paragraphs ?? [];
    expect(paras).toHaveLength(3);
    expect(paras[0]?.text).toBe("x=1");
    expect(paras[0]?.warning).toBeUndefined();
    expect(paras[1]?.text).toBe("(a/b)");
    expect(paras[2]?.text).toBe("Fallback Matrix");
    expect(paras[2]?.runs?.[0]).toMatchObject({ fontSize: 12, color: "#92400e" });
    expect(paras[2]?.warning).toContain("fallback");

    const warnings: string[] = [];
    const { canvas, fillTexts } = makeFakeCanvas();
    if (!slide) throw new Error("expected slide 0");
    await renderPptxSlideToCanvas(slide, pres, canvas, { scale: 1 }, new Map(), undefined, (w) =>
      warnings.push(w),
    );
    expect(fillTexts.map((f) => f.text)).toContain("x=1");
    expect(fillTexts.map((f) => f.text)).toContain("Fallback Matrix");
    expect(warnings.some((w) => w.includes("a14:m"))).toBe(true);
  });
});
