import { describe, expect, it } from "vitest";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { parsePptxArchive } from "../src/adapters/pptx/pptx-parser.js";
import { buildPptxSlideSpans } from "../src/adapters/pptx/pptx-renderer.js";
import { parsePptxParagraph } from "../src/adapters/pptx/pptx-text-parse.js";
import { parseBodyPr } from "../src/adapters/pptx/pptx-text-styles.js";
import { parseThemeColors } from "../src/adapters/pptx/pptx-theme.js";
import type { PptxTextBox } from "../src/adapters/pptx/pptx-types.js";
import { layoutPptxTextBoxLines } from "../src/adapters/pptx/pptx-wrap.js";

const enc = new TextEncoder();

function buildPptx(files: Readonly<Record<string, string>>): Uint8Array {
  return buildStoredZip(
    Object.entries(files).map(([name, body]) => ({ name, data: enc.encode(body) })),
  );
}

describe("Phase 50-3 PPTX text layout, alignment, run styles, search & outline", () => {
  it("#1612 + #1588 aligns right/center and computes spans using the exact same measurer, applies lnSpc/justify/numCol", () => {
    const exactMeasurer = (text: string) => text.length * 4;
    const box: PptxTextBox = {
      x: 0,
      y: 0,
      width: 300,
      height: 120,
      insets: { left: 10, top: 10, right: 10, bottom: 10 },
      paragraphs: [
        {
          text: "dist right",
          fontSize: 12,
          bold: false,
          color: "#000",
          align: "right",
          lineSpacingPct: 2,
        },
        {
          text: "second",
          fontSize: 12,
          bold: false,
          color: "#000",
          align: "left",
        },
      ],
    };
    const lines = layoutPptxTextBoxLines(box, exactMeasurer);
    // innerX = 10, availW = 280, "dist right" width = 40 -> x = 250, right edge = 290
    expect(lines[0]?.x).toBe(250);
    expect((lines[0]?.x ?? 0) + (lines[0]?.width ?? 0)).toBe(290);
    // 200% line spacing: 12 * 1.35 * 2 = 32.4pt
    expect(lines[1]?.y).toBeCloseTo(10 + 12 * 1.35 * 2, 4);

    const parsedBody = parseBodyPr(
      '<a:bodyPr numCol="2" vert="eaVert"><a:normAutofit fontScale="75000"/></a:bodyPr>',
    );
    expect(parsedBody).toEqual({ numCol: 2, vert: "eaVert", fontScale: 0.75 });
  });

  it("#1574 parses vert, spcAft, and highlight color separately from text color", () => {
    const theme = parseThemeColors("<a:theme/>");
    const p = parsePptxParagraph(
      '<a:pPr><a:spcAft><a:spcPts val="1800"/></a:spcAft></a:pPr><a:r><a:rPr sz="1600"><a:highlight><a:srgbClr val="FFFF00"/></a:highlight></a:rPr><a:t>HL</a:t></a:r>',
      theme,
      1,
      new Map(),
    );
    expect(p?.spaceAfter).toBe(18);
    expect(p?.runs?.[0]?.highlightColor).toBe("#ffff00");
    expect(p?.runs?.[0]?.color).toBe("#0f172a"); // NOT yellow!
  });

  it("#1474 parses underline/strike/superscript/cap=all/fontScale and resets auto-numbering when format changes", () => {
    const theme = parseThemeColors("<a:theme/>");
    const counters = new Map<string, number>();
    const types = new Map<string, string>();
    const p1 = parsePptxParagraph(
      '<a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr><a:r><a:rPr sz="2000" u="sng" strike="sngStrike" baseline="30000" cap="all"/><a:t>hi</a:t></a:r>',
      theme,
      1,
      counters,
      undefined,
      0.5,
      types,
    );
    expect(p1?.listMarker).toBe("1.");
    expect(p1?.runs?.[0]).toMatchObject({
      text: "HI",
      fontSize: 10,
      underline: true,
      strike: true,
      baseline: 30000,
    });
    const p2 = parsePptxParagraph(
      '<a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr><a:r><a:t>two</a:t></a:r>',
      theme,
      1,
      counters,
      undefined,
      1,
      types,
    );
    const p3 = parsePptxParagraph(
      '<a:pPr><a:buAutoNum type="alphaLcParenR"/></a:pPr><a:r><a:t>alpha</a:t></a:r>',
      theme,
      1,
      counters,
      undefined,
      1,
      types,
    );
    const p4 = parsePptxParagraph(
      "<a:r><a:t>plain</a:t></a:r>",
      theme,
      1,
      counters,
      undefined,
      1,
      types,
    );
    const p5 = parsePptxParagraph(
      '<a:pPr><a:buAutoNum type="alphaLcParenR"/></a:pPr><a:r><a:t>reset</a:t></a:r>',
      theme,
      1,
      counters,
      undefined,
      1,
      types,
    );
    expect([p2?.listMarker, p3?.listMarker, p4?.listMarker, p5?.listMarker]).toEqual([
      "2.",
      "a)",
      undefined,
      "a)",
    ]);
  });

  it("#1167 preserves spaces across line wraps in extracted fullText for phrase search", () => {
    const words = Array.from({ length: 60 }, (_, i) => `이행한다${i + 1}`);
    const text = words.join(" ");
    const slide = {
      slideIndex: 0,
      title: "Wrap",
      backgroundColor: "#ffffff",
      textBoxes: [
        {
          x: 0,
          y: 0,
          width: 240,
          height: 400,
          paragraphs: [{ text, fontSize: 12, bold: false, color: "#000", align: "left" as const }],
        },
      ],
      images: [],
      tables: [],
    };
    const { fullText } = buildPptxSlideSpans(slide, 720, 540);
    for (let i = 0; i < words.length - 1; i++) {
      expect(fullText, `pair ${i + 1}`).toContain(`${words[i]} ${words[i + 1]}`);
    }
  });

  it("#1476 picks title placeholder for outline, computes slide numbers with hidden slides + firstSlideNum, and respects layout showMasterSp", async () => {
    const zip = buildPptx({
      "ppt/presentation.xml": `<p:presentation firstSlideNum="5"><p:sldSz cx="9144000" cy="6858000"/><p:sldIdLst><p:sldId id="1" r:id="rId1"/><p:sldId id="2" r:id="rId2"/><p:sldId id="3" r:id="rId3"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships>
        <Relationship Id="rId1" Target="slides/slide1.xml"/>
        <Relationship Id="rId2" Target="slides/slide2.xml"/>
        <Relationship Id="rId3" Target="slides/slide3.xml"/>
      </Relationships>`,
      "ppt/slideMasters/slideMaster1.xml": `<p:sldMaster><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="9" name="Logo"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="635000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>MASTER_LOGO</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sldMaster>`,
      "ppt/slideLayouts/slideLayout1.xml": `<p:sldLayout showMasterSp="0"><p:cSld><p:spTree/></p:cSld></p:sldLayout>`,
      "ppt/slideLayouts/_rels/slideLayout1.xml.rels": `<Relationships><Relationship Id="rIdM" Target="../slideMasters/slideMaster1.xml"/></Relationships>`,
      "ppt/slides/_rels/slide1.xml.rels": `<Relationships><Relationship Id="rIdL" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`,
      "ppt/slides/_rels/slide2.xml.rels": `<Relationships><Relationship Id="rIdL" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`,
      "ppt/slides/_rels/slide3.xml.rels": `<Relationships><Relationship Id="rIdL" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`,
      "ppt/slides/slide1.xml": `<p:sld><p:cSld><p:spTree>
        <p:sp><p:nvSpPr><p:cNvPr id="1" name="Note"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="635000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>2024년 회사 기밀</a:t></a:r></a:p></p:txBody></p:sp>
        <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="635000"/><a:ext cx="5080000" cy="635000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>진짜 제목</a:t></a:r></a:p></p:txBody></p:sp>
      </p:spTree></p:cSld></p:sld>`,
      "ppt/slides/slide2.xml": `<p:sld show="0"><p:cSld><p:spTree/></p:cSld></p:sld>`,
      "ppt/slides/slide3.xml": `<p:sld><p:cSld><p:spTree>
        <p:sp><p:nvSpPr><p:cNvPr id="3" name="Num"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="635000"/></a:xfrm></p:spPr><p:txBody><a:p><a:fld type="slidenum"><a:t>0</a:t></a:fld></a:p></p:txBody></p:sp>
      </p:spTree></p:cSld></p:sld>`,
    });
    const pres = await parsePptxArchive(zip, "outline.pptx");
    expect(pres.slides).toHaveLength(2);
    expect(pres.slides[0]?.title).toBe("진짜 제목");
    // Layout showMasterSp="0" must suppress MASTER_LOGO
    expect(
      pres.slides[0]?.textBoxes.some((b) =>
        b.paragraphs.some((p) => p.text.includes("MASTER_LOGO")),
      ),
    ).toBe(false);
    // firstSlideNum="5" + rawIdx=2 (counting hidden slide 2) => slide number 7
    expect(pres.slides[1]?.textBoxes[0]?.paragraphs[0]?.text).toBe("7");
  });
});
