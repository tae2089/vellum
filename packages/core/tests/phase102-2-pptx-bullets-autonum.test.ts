import { describe, expect, it, vi } from "vitest";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import {
  attachPptxAutoNumStats,
  clampPptxLevel,
  createPptxAutoNumStats,
  PPTX_MAX_LEVEL,
  PPTX_MIN_LEVEL,
} from "../src/adapters/pptx/pptx-autonum.js";
import { mapSymbolBulletChar } from "../src/adapters/pptx/pptx-bullet-utils.js";
import { collectSlideMediaPaths } from "../src/adapters/pptx/pptx-geometry.js";
import { parsePptxArchive } from "../src/adapters/pptx/pptx-parser.js";
import { drawPptxTableCellText } from "../src/adapters/pptx/pptx-table-cell.js";
import { parsePptxParagraph } from "../src/adapters/pptx/pptx-text-parse.js";
import {
  drawPptxBoxTextLines,
  emitPptxTextWarnings,
} from "../src/adapters/pptx/pptx-text-render.js";
import type { PptxThemeColors } from "../src/adapters/pptx/pptx-theme.js";
import type { PptxSlide, PptxTextBox } from "../src/adapters/pptx/pptx-types.js";
import { layoutPptxTextBoxLines } from "../src/adapters/pptx/pptx-wrap.js";

const enc = new TextEncoder();

const TEST_THEME: PptxThemeColors = new Map([
  ["dk1", "#0f172a"],
  ["lt1", "#ffffff"],
  ["accent1", "#2563eb"],
  ["accent2", "#dc2626"],
]);

function makeCanvasSpy() {
  const texts: Array<{ text: string; x: number; y: number; font: string; fillStyle: string }> = [];
  const images: Array<{ x: number; y: number; w: number; h: number }> = [];
  const ctx = {
    font: "",
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    textBaseline: "",
    textAlign: "",
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    scale: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    fillRect: vi.fn(),
    fillText: vi.fn((text: string, x: number, y: number) => {
      texts.push({ text, x, y, font: ctx.font, fillStyle: String(ctx.fillStyle) });
    }),
    drawImage: vi.fn((_img: unknown, x: number, y: number, w: number, h: number) => {
      images.push({ x, y, w, h });
    }),
    measureText: vi.fn((text: string) => ({ width: text.length * 8 })),
  } as unknown as CanvasRenderingContext2D;
  return { ctx, texts, images };
}

function makeTinyPng(): Uint8Array {
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
    0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
    0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
    0x44, 0xae, 0x42, 0x60, 0x82,
  ]);
}

function makePptxWithMasterBullet(
  masterBodyStyleXml: string,
  slideParagraphsXml: string,
  extraEntries: Array<{ name: string; data: Uint8Array }> = [],
  slideRelsXml = `<Relationships>
    <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  </Relationships>`,
  masterRelsXml = `<Relationships>
    <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
    <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
  </Relationships>`,
): Uint8Array {
  return buildStoredZip([
    {
      name: "ppt/presentation.xml",
      data: enc.encode(`<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst>
        <p:sldId id="256" r:id="rId1"/>
      </p:sldIdLst></p:presentation>`),
    },
    {
      name: "ppt/_rels/presentation.xml.rels",
      data: enc.encode(`<Relationships>
        <Relationship Id="rId1" Target="slides/slide1.xml"/>
      </Relationships>`),
    },
    {
      name: "ppt/theme/theme1.xml",
      data: enc.encode(`<a:theme><a:themeElements><a:clrScheme name="T">
        <a:dk1><a:srgbClr val="0F172A"/></a:dk1>
        <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
        <a:accent1><a:srgbClr val="2563EB"/></a:accent1>
        <a:accent2><a:srgbClr val="DC2626"/></a:accent2>
      </a:clrScheme></a:themeElements></a:theme>`),
    },
    {
      name: "ppt/slideMasters/slideMaster1.xml",
      data: enc.encode(`<p:sldMaster><p:cSld><p:spTree/></p:cSld><p:txStyles>
        <p:bodyStyle>${masterBodyStyleXml}</p:bodyStyle>
      </p:txStyles></p:sldMaster>`),
    },
    { name: "ppt/slideMasters/_rels/slideMaster1.xml.rels", data: enc.encode(masterRelsXml) },
    {
      name: "ppt/slideLayouts/slideLayout1.xml",
      data: enc.encode(`<p:sldLayout><p:cSld><p:spTree/></p:cSld></p:sldLayout>`),
    },
    {
      name: "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
      data: enc.encode(`<Relationships>
        <Relationship Id="rId1" Target="../slideMasters/slideMaster1.xml"/>
      </Relationships>`),
    },
    {
      name: "ppt/slides/slide1.xml",
      data: enc.encode(`<p:sld showMasterSp="0"><p:cSld><p:spTree><p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Body"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="635000" y="635000"/><a:ext cx="6350000" cy="3810000"/></a:xfrm></p:spPr>
        <p:txBody>${slideParagraphsXml}</p:txBody>
      </p:sp></p:spTree></p:cSld></p:sld>`),
    },
    { name: "ppt/slides/_rels/slide1.xml.rels", data: enc.encode(slideRelsXml) },
    ...extraEntries,
  ]);
}

describe("Phase 102-2 #1667: Wingdings/Symbol/Webdings bullet Unicode mapping", () => {
  it("maps Wingdings, Wingdings 2/3, Symbol, Webdings and PUA variants while falling back unmapped chars to bullet", () => {
    expect(mapSymbolBulletChar("§", "Wingdings")).toBe("▪");
    expect(mapSymbolBulletChar("Ø", "Wingdings")).toBe("➢");
    expect(mapSymbolBulletChar("ü", "Wingdings")).toBe("✓");
    expect(mapSymbolBulletChar("q", "Wingdings")).toBe("❑");
    expect(mapSymbolBulletChar("n", "Wingdings")).toBe("■");
    expect(mapSymbolBulletChar("l", "Wingdings")).toBe("●");
    expect(mapSymbolBulletChar("v", "Wingdings")).toBe("❖");

    expect(mapSymbolBulletChar("\uF0A7", "Wingdings")).toBe("▪");
    expect(mapSymbolBulletChar("\uF0D8", "Wingdings")).toBe("➢");
    expect(mapSymbolBulletChar("\uF0FC", "Wingdings")).toBe("✓");
    expect(mapSymbolBulletChar("\uF071", "Wingdings")).toBe("❑");

    expect(mapSymbolBulletChar("P", "Wingdings 2")).toBe("✓");
    expect(mapSymbolBulletChar("£", "Wingdings 2")).toBe("■");
    expect(mapSymbolBulletChar("u", "Wingdings 3")).toBe("▶");
    expect(mapSymbolBulletChar("g", "Wingdings 3")).toBe("➔");
    expect(mapSymbolBulletChar("·", "Symbol")).toBe("•");
    expect(mapSymbolBulletChar("¨", "Symbol")).toBe("♦");
    expect(mapSymbolBulletChar("®", "Symbol")).toBe("→");
    expect(mapSymbolBulletChar("a", "Webdings")).toBe("✓");
    expect(mapSymbolBulletChar("g", "Webdings")).toBe("■");

    // Unmapped characters in symbol fonts fall back to "•".
    expect(mapSymbolBulletChar("Z", "Wingdings")).toBe("•");
    expect(mapSymbolBulletChar("?", "Symbol")).toBe("•");
    expect(mapSymbolBulletChar("z", "Webdings")).toBe("•");

    // Normal/standard fonts keep original glyphs unchanged.
    expect(mapSymbolBulletChar("§", "Arial")).toBe("§");
    expect(mapSymbolBulletChar("§", "Calibri")).toBe("§");
    expect(mapSymbolBulletChar("§", undefined)).toBe("§");
    expect(mapSymbolBulletChar("ü", "Pretendard")).toBe("ü");
  });

  it("parses <a:buFont> on paragraphs and inherits Wingdings from master/layout styles", async () => {
    const zip = makePptxWithMasterBullet(
      `<a:lvl1pPr><a:buFont typeface="Wingdings"/><a:buChar char="§"/><a:defRPr sz="1600"/></a:lvl1pPr>`,
      `<a:p><a:pPr lvl="0"/><a:r><a:t>Inherited square</a:t></a:r></a:p>
       <a:p><a:pPr lvl="0"><a:buChar char="Ø"/></a:pPr><a:r><a:t>Inherited font arrow</a:t></a:r></a:p>
       <a:p><a:pPr lvl="0"><a:buFont typeface="Wingdings"/><a:buChar char="ü"/></a:pPr><a:r><a:t>Direct check</a:t></a:r></a:p>
       <a:p><a:pPr lvl="0"><a:buFont typeface="Wingdings"/><a:buChar char="q"/></a:pPr><a:r><a:t>Direct hollow</a:t></a:r></a:p>
       <a:p><a:pPr lvl="0"><a:buFont typeface="Wingdings"/><a:buChar char="Z"/></a:pPr><a:r><a:t>Unmapped fallback</a:t></a:r></a:p>
       <a:p><a:pPr lvl="0"><a:buFont typeface="Arial"/><a:buChar char="§"/></a:pPr><a:r><a:t>Standard Arial section</a:t></a:r></a:p>
       <a:p><a:pPr lvl="0"><a:buFontTx/><a:buChar char="§"/></a:pPr><a:r><a:t>buFontTx override</a:t></a:r></a:p>`,
    );
    const pres = await parsePptxArchive(zip, "wingdings.pptx");
    const markers = pres.slides[0]?.textBoxes[0]?.paragraphs.map((p) => p.listMarker);
    expect(markers).toEqual(["▪", "➢", "✓", "❑", "•", "§", "§"]);
  });
});

describe("Phase 102-2 #1675: Bullet color (buClr) and size (buSzPct / buSzPts)", () => {
  it("parses direct and master-inherited buClr, buSzPct, buSzPts and honors *Tx resets", async () => {
    const zip = makePptxWithMasterBullet(
      `<a:lvl1pPr>
        <a:buClr><a:schemeClr val="accent2"/></a:buClr>
        <a:buSzPct val="150000"/>
        <a:buChar char="•"/>
        <a:defRPr sz="1600"/>
      </a:lvl1pPr>`,
      `<a:p><a:pPr lvl="0"/><a:r><a:rPr sz="1600"/><a:t>Inherited red 150%</a:t></a:r></a:p>
       <a:p><a:pPr lvl="0"><a:buClr><a:srgbClr val="059669"/></a:buClr><a:buSzPct val="200000"/></a:pPr><a:r><a:rPr sz="1400"/><a:t>Green 200%</a:t></a:r></a:p>
       <a:p><a:pPr lvl="0"><a:buClr><a:schemeClr val="accent1"/></a:buClr><a:buSzPts val="2600"/></a:pPr><a:r><a:rPr sz="1400"/><a:t>Blue 26pt</a:t></a:r></a:p>
       <a:p><a:pPr lvl="0"><a:buClrTx/><a:buSzTx/></a:pPr><a:r><a:rPr sz="1400"/><a:t>Reset to run</a:t></a:r></a:p>`,
    );
    const pres = await parsePptxArchive(zip, "bullet-style.pptx");
    const paras = pres.slides[0]?.textBoxes[0]?.paragraphs ?? [];
    expect(paras[0]).toMatchObject({ bulletColor: "#dc2626", bulletFontSize: 24 });
    expect(paras[1]).toMatchObject({ bulletColor: "#059669", bulletFontSize: 28 });
    expect(paras[2]).toMatchObject({ bulletColor: "#2563eb", bulletFontSize: 26 });
    expect(paras[3]?.bulletColor).toBeUndefined();
    expect(paras[3]?.bulletFontSize).toBeUndefined();
  });

  it("scales buSzPts by fontScale and reserves wider markerOffset in layout & rendering", () => {
    const para = parsePptxParagraph(
      `<a:p><a:pPr><a:buClr><a:srgbClr val="DC2626"/></a:buClr><a:buSzPts val="3000"/><a:buChar char="■"/></a:pPr><a:r><a:rPr sz="1200"><a:solidFill><a:srgbClr val="0F172A"/></a:solidFill></a:rPr><a:t>Scaled bullet</a:t></a:r></a:p>`,
      TEST_THEME,
      1,
      new Map(),
      undefined,
      0.8,
    );
    expect(para?.bulletColor).toBe("#dc2626");
    expect(para?.bulletFontSize).toBe(24);
    if (!para) return;

    const normalBox: PptxTextBox = {
      x: 10,
      y: 10,
      width: 300,
      height: 80,
      paragraphs: [{ ...para, bulletFontSize: 12 }],
    };
    const bigBox: PptxTextBox = {
      x: 10,
      y: 10,
      width: 300,
      height: 80,
      paragraphs: [para],
    };
    const normalLine = layoutPptxTextBoxLines(normalBox)[0];
    const bigLine = layoutPptxTextBoxLines(bigBox)[0];
    expect((bigLine?.x ?? 0) > (normalLine?.x ?? 0)).toBe(true);
    expect(bigLine?.bulletColor).toBe("#dc2626");
    expect(bigLine?.bulletFontSize).toBe(24);

    const { ctx, texts } = makeCanvasSpy();
    drawPptxBoxTextLines(ctx, bigBox, "sans-serif");
    const markerDraw = texts.find((t) => t.text === "■");
    const bodyDraw = texts.find((t) => t.text === "Scaled bullet");
    expect(markerDraw?.fillStyle).toBe("#dc2626");
    expect(markerDraw?.font).toContain("24px");
    expect(bodyDraw?.fillStyle).toBe("#0f172a");

    const tableSpy = makeCanvasSpy();
    drawPptxTableCellText(
      tableSpy.ctx,
      { text: "Scaled bullet", paragraphs: [para] },
      0,
      0,
      200,
      40,
      12,
      false,
      "#0f172a",
      "left",
      "t",
      "sans-serif",
    );
    expect(tableSpy.texts.find((t) => t.text === "■")?.fillStyle).toBe("#dc2626");
    expect(tableSpy.texts.find((t) => t.text === "■")?.font).toContain("24px");
  });
});

describe("Phase 102-2 #1682: Picture bullets (a:buBlip)", () => {
  it("resolves slide & master a:buBlip media paths, renders bitmaps, and falls back to bullet with warning", async () => {
    const png = makeTinyPng();
    const zip = makePptxWithMasterBullet(
      `<a:lvl1pPr><a:buBlip><a:blip r:embed="rId3"/></a:buBlip></a:lvl1pPr>`,
      `<a:p><a:pPr lvl="0"/><a:r><a:t>Master picture bullet</a:t></a:r></a:p>
       <a:p><a:pPr lvl="0"><a:buBlip><a:blip r:embed="rId5"/></a:buBlip></a:pPr><a:r><a:t>Slide picture bullet</a:t></a:r></a:p>
       <a:p><a:pPr lvl="0"><a:buBlip><a:blip r:embed="rIdMissing"/></a:buBlip></a:pPr><a:r><a:t>Broken picture bullet</a:t></a:r></a:p>
       <a:p><a:pPr lvl="0"><a:buNone/></a:pPr><a:r><a:t>Suppressed</a:t></a:r></a:p>`,
      [
        { name: "ppt/media/master-dot.png", data: png },
        { name: "ppt/media/slide-dot.png", data: png },
      ],
      `<Relationships>
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
        <Relationship Id="rId5" Target="../media/slide-dot.png"/>
      </Relationships>`,
      `<Relationships>
        <Relationship Id="rId1" Target="../slideLayouts/slideLayout1.xml"/>
        <Relationship Id="rId2" Target="../theme/theme1.xml"/>
        <Relationship Id="rId3" Target="../media/master-dot.png"/>
      </Relationships>`,
    );
    const pres = await parsePptxArchive(zip, "bublip.pptx");
    const slide = pres.slides[0] as PptxSlide;
    const paras = slide.textBoxes[0]?.paragraphs ?? [];
    expect(paras[0]?.bulletImagePath).toBe("ppt/media/master-dot.png");
    expect(paras[0]?.listMarker).toBe("•");
    expect(paras[1]?.bulletImagePath).toBe("ppt/media/slide-dot.png");
    expect(paras[1]?.listMarker).toBe("•");
    expect(paras[2]?.bulletImagePath).toBeUndefined();
    expect(paras[2]?.listMarker).toBe("•");
    expect(paras[2]?.warning).toContain("a:buBlip");
    expect(paras[3]?.bulletImagePath).toBeUndefined();
    expect(paras[3]?.listMarker).toBeUndefined();

    expect(collectSlideMediaPaths(slide)).toEqual(
      expect.arrayContaining(["ppt/media/master-dot.png", "ppt/media/slide-dot.png"]),
    );
    expect(pres.media.has("ppt/media/master-dot.png")).toBe(true);
    expect(pres.media.has("ppt/media/slide-dot.png")).toBe(true);

    const warnings: string[] = [];
    emitPptxTextWarnings(slide, (w) => warnings.push(w));
    expect(warnings.some((w) => w.includes("a:buBlip"))).toBe(true);

    // Draws image when bitmap is available; falls back to "•" when absent.
    const fakeBmp = { width: 16, height: 16 } as unknown as ImageBitmap;
    const spyWithBmp = makeCanvasSpy();
    drawPptxBoxTextLines(
      spyWithBmp.ctx,
      slide.textBoxes[0] as PptxTextBox,
      "sans-serif",
      new Map([["ppt/media/slide-dot.png", fakeBmp]]),
    );
    expect(spyWithBmp.images).toHaveLength(1);
    expect(spyWithBmp.texts.filter((t) => t.text === "•")).toHaveLength(2);
  });
});

describe("Phase 102-2 #1690: Level clamping [0..8] and linear auto-numbering", () => {
  it("clamps paragraph levels to OOXML bounds [0, 8]", () => {
    expect(clampPptxLevel(-10)).toBe(PPTX_MIN_LEVEL);
    expect(clampPptxLevel(Number.NaN)).toBe(PPTX_MIN_LEVEL);
    expect(clampPptxLevel(Number.POSITIVE_INFINITY)).toBe(PPTX_MIN_LEVEL);
    expect(clampPptxLevel(0)).toBe(0);
    expect(clampPptxLevel(4)).toBe(4);
    expect(clampPptxLevel(8)).toBe(PPTX_MAX_LEVEL);
    expect(clampPptxLevel(9)).toBe(PPTX_MAX_LEVEL);
    expect(clampPptxLevel(10_000)).toBe(PPTX_MAX_LEVEL);
  });

  it("preserves multi-level numbering, format resets, and bullet resets", () => {
    const counters = new Map<string, number>();
    const p = (lvl: number, markerXml: string) =>
      parsePptxParagraph(
        `<a:p><a:pPr lvl="${lvl}">${markerXml}</a:pPr><a:r><a:t>Item</a:t></a:r></a:p>`,
        TEST_THEME,
        1,
        counters,
      )?.listMarker;

    expect(p(-5, `<a:buAutoNum type="arabicPeriod"/>`)).toBe("1.");
    expect(p(1, `<a:buAutoNum type="alphaLcParenR"/>`)).toBe("a)");
    expect(p(2, `<a:buAutoNum type="romanLcPeriod"/>`)).toBe("i.");
    expect(p(2, `<a:buAutoNum type="romanLcPeriod"/>`)).toBe("ii.");
    expect(p(1, `<a:buAutoNum type="alphaLcParenR"/>`)).toBe("b)");
    expect(p(2, `<a:buAutoNum type="romanLcPeriod"/>`)).toBe("i.");
    expect(p(0, `<a:buAutoNum type="arabicPeriod"/>`)).toBe("2.");
    expect(p(1, `<a:buAutoNum type="alphaLcParenR"/>`)).toBe("a)");
    expect(p(1, `<a:buAutoNum type="arabicPeriod"/>`)).toBe("1.");
    expect(p(5, `<a:buAutoNum type="arabicPeriod"/>`)).toBe("1.");
    expect(p(2, `<a:buChar char="•"/>`)).toBe("•");
    expect(p(5, `<a:buAutoNum type="arabicPeriod"/>`)).toBe("1.");
    expect(p(999, `<a:buAutoNum type="arabicPeriod"/>`)).toBe("1.");
    expect(p(8, `<a:buAutoNum type="arabicPeriod"/>`)).toBe("2.");
    expect(counters.size).toBeLessThanOrEqual(9);
  });

  it("scales work linearly (~2.0x for 2N vs N paragraphs) via deterministic step counter", () => {
    const runPattern = (count: number, levelFn: (i: number) => number) => {
      const counters = new Map<string, number>();
      const stats = createPptxAutoNumStats();
      attachPptxAutoNumStats(counters, stats);
      for (let i = 0; i < count; i++) {
        parsePptxParagraph(
          `<a:p><a:pPr lvl="${levelFn(i)}"><a:buAutoNum type="arabicPeriod"/></a:pPr><a:r><a:t>P${i}</a:t></a:r></a:p>`,
          TEST_THEME,
          1,
          counters,
        );
      }
      return { stats, size: counters.size };
    };

    const escalatingN = runPattern(200, (i) => i);
    const escalating2N = runPattern(400, (i) => i);
    expect(escalatingN.size).toBeLessThanOrEqual(9);
    expect(escalating2N.size).toBeLessThanOrEqual(9);
    const escRatio = escalating2N.stats.totalWork / escalatingN.stats.totalWork;
    expect(escRatio).toBeGreaterThanOrEqual(1.95);
    expect(escRatio).toBeLessThanOrEqual(2.05);

    const sawtoothN = runPattern(270, (i) => i % 9);
    const sawtooth2N = runPattern(540, (i) => i % 9);
    const sawRatio = sawtooth2N.stats.totalWork / sawtoothN.stats.totalWork;
    expect(sawRatio).toBeGreaterThanOrEqual(1.95);
    expect(sawRatio).toBeLessThanOrEqual(2.05);

    const altN = runPattern(200, (i) => (i % 2 === 0 ? 0 : 8));
    const alt2N = runPattern(400, (i) => (i % 2 === 0 ? 0 : 8));
    const altRatio = alt2N.stats.totalWork / altN.stats.totalWork;
    expect(altRatio).toBeGreaterThanOrEqual(1.95);
    expect(altRatio).toBeLessThanOrEqual(2.05);
  });
});
