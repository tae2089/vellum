import { describe, expect, it } from "vitest";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { PptxDocumentAdapter } from "../src/adapters/pptx/pptx-adapter.js";
import { buildPptxSlideSpans } from "../src/adapters/pptx/pptx-renderer.js";
import { VellumEngine } from "../src/engine.js";
import type { WebFontLoader } from "../src/fonts/font-loader.js";
import { parsePptxArchive } from "./pptx-test-parse.js";

const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const enc = new TextEncoder();

function makePptx(files: Record<string, string>): Uint8Array {
  return buildStoredZip(
    Object.entries(files).map(([name, body]) => ({ name, data: enc.encode(body) })),
  );
}

function makeFakeCanvas() {
  const calls: Array<{ fn: string; args: unknown[]; font?: string; fillStyle?: string }> = [];
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textBaseline: "top",
    textAlign: "left",
    save: () => {},
    restore: () => {},
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    rect: (...args: unknown[]) => calls.push({ fn: "rect", args }),
    ellipse: () => {},
    roundRect: () => {},
    fill: () => calls.push({ fn: "fill", args: [], fillStyle: ctx.fillStyle }),
    stroke: () => calls.push({ fn: "stroke", args: [] }),
    fillRect: (...args: unknown[]) =>
      calls.push({ fn: "fillRect", args, fillStyle: ctx.fillStyle }),
    strokeRect: (...args: unknown[]) => calls.push({ fn: "strokeRect", args }),
    fillText: (...args: unknown[]) =>
      calls.push({ fn: "fillText", args, font: ctx.font, fillStyle: ctx.fillStyle }),
  };
  const canvas = {
    style: { width: "", height: "" },
    width: 0,
    height: 0,
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;
  return { canvas, calls };
}

describe("Batch 19: PPTX wrap, groups, fill/stroke, tables, per-run styles, theme & load race", () => {
  it("#509: wraps long 24pt text inside narrow box, preserves a:br & a:fld slidenum, and matches span rects", async () => {
    const longSentence =
      "International agreement terms require careful multi-line wrapping inside narrow presentation text boxes without horizontal squashing.";
    const pptx = makePptx({
      "ppt/presentation.xml": `<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/></Relationships>`,
      "ppt/slides/slide1.xml": `<p:sld><p:cSld><p:spTree>
        <p:sp>
          <p:spPr><a:xfrm><a:off x="508000" y="508000"/><a:ext cx="2540000" cy="1270000"/></a:xfrm></p:spPr>
          <p:txBody><a:p><a:r><a:rPr sz="2400"/><a:t>${longSentence}</a:t></a:r></a:p></p:txBody>
        </p:sp>
        <p:sp>
          <p:spPr><a:xfrm><a:off x="508000" y="3810000"/><a:ext cx="2540000" cy="635000"/></a:xfrm></p:spPr>
          <p:txBody><a:p>
            <a:r><a:rPr sz="1400"/><a:t>Line1</a:t></a:r><a:br/><a:r><a:rPr sz="1400"/><a:t>Line2 </a:t></a:r>
            <a:fld type="slidenum"><a:rPr sz="1400"/><a:t>99</a:t></a:fld>
          </a:p></p:txBody>
        </p:sp>
      </p:spTree></p:cSld></p:sld>`,
    });
    const pres = await parsePptxArchive(pptx, "wrap.pptx");
    const slide = pres.slides[0];
    if (!slide) throw new Error("expected slide 0");
    const { spans, fullText } = buildPptxSlideSpans(slide, pres.slideWidthPt, pres.slideHeightPt);
    expect(spans.length).toBeGreaterThan(4);
    expect(fullText).toContain("Line1");
    expect(fullText).toContain("Line2 1");
    const line1Span = spans.find((s) => s.text === "Line1");
    const line2Span = spans.find((s) => s.text === "Line2 1");
    expect(line2Span?.rect.top ?? 0).toBeGreaterThan(line1Span?.rect.top ?? 0);
    const { canvas, calls } = makeFakeCanvas();
    const adapter = new PptxDocumentAdapter();
    await adapter.load({ bytes: pptx, fileName: "wrap.pptx", mimeType: PPTX_MIME }, {});
    await adapter.renderPage(0, canvas, { scale: 1 });
    // Ensure fillText is called without a 4th squashing maxWidth argument
    expect(calls.filter((c) => c.fn === "fillText").every((c) => c.args.length === 3)).toBe(true);
  });

  it("#510: applies nested group transforms, renders textless filled shapes, dedupes AlternateContent, and skips hidden slides", async () => {
    const pptx = makePptx({
      "ppt/presentation.xml": `<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="r1"/><p:sldId id="257" r:id="r2"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/><Relationship Id="r2" Target="slides/slide2.xml"/></Relationships>`,
      "ppt/slides/slide1.xml": `<p:sld><p:cSld><p:spTree>
        <p:grpSp>
          <p:grpSpPr><a:xfrm><a:off x="2540000" y="1905000"/><a:ext cx="2540000" cy="1270000"/><a:chOff x="0" y="0"/><a:chExt cx="2540000" cy="1270000"/></a:xfrm></p:grpSpPr>
          <p:sp>
            <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="635000"/></a:xfrm></p:spPr>
            <p:txBody><a:p><a:r><a:t>Grouped</a:t></a:r></a:p></p:txBody>
          </p:sp>
        </p:grpSp>
        <p:sp>
          <p:spPr><a:xfrm><a:off x="127000" y="127000"/><a:ext cx="635000" cy="635000"/></a:xfrm><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="ff0000"/></a:solidFill></p:spPr>
        </p:sp>
        <mc:AlternateContent>
          <mc:Choice><p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="381000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>OnceOnly</a:t></a:r></a:p></p:txBody></p:sp></mc:Choice>
          <mc:Fallback><p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="381000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>OnceOnly</a:t></a:r></a:p></p:txBody></p:sp></mc:Fallback>
        </mc:AlternateContent>
      </p:spTree></p:cSld></p:sld>`,
      "ppt/slides/slide2.xml": `<p:sld show="0"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Hidden</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    });
    const pres = await parsePptxArchive(pptx, "grp.pptx");
    expect(pres.slides).toHaveLength(1);
    expect(pres.warnings?.some((w) => w.includes("hidden"))).toBe(true);
    const firstSlide = pres.slides[0];
    const grouped = firstSlide?.textBoxes.find((b) => b.paragraphs[0]?.text === "Grouped");
    expect(grouped?.x).toBeCloseTo(200, 1);
    expect(grouped?.y).toBeCloseTo(150, 1);
    const redBox = firstSlide?.textBoxes.find((b) => b.fillColor === "#ff0000");
    expect(redBox).toBeDefined();
    expect(firstSlide?.textBoxes.filter((b) => b.paragraphs[0]?.text === "OnceOnly")).toHaveLength(
      1,
    );
  });

  it("#565: stale concurrent PPTX load does not overwrite newer document body, search, or render", async () => {
    const alpha = makePptx({
      "ppt/presentation.xml": `<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/></Relationships>`,
      "ppt/slides/slide1.xml": `<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>ALPHA</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    });
    const beta = makePptx({
      "ppt/presentation.xml": `<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/></Relationships>`,
      "ppt/slides/slide1.xml": `<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>BETA</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    });
    let alphaStarted!: () => void;
    const onAlphaStart = new Promise<void>((resolve) => {
      alphaStarted = resolve;
    });
    let releaseAlpha!: () => void;
    let calls = 0;
    const fakeLoader = {
      loadFontsForDocument: async () => {
        calls += 1;
        if (calls === 1) {
          alphaStarted();
          await new Promise<void>((resolve) => {
            releaseAlpha = resolve;
          });
        }
        return { familyMap: new Map(), loadedAssets: [] };
      },
    } as unknown as WebFontLoader;
    const adapter = new PptxDocumentAdapter(fakeLoader);
    const engine = new VellumEngine({ customFontUrl: "https://fonts.example" });
    engine.registerAdapter(adapter);
    const pAlpha = engine.load(new File([alpha], "ALPHA.pptx", { type: PPTX_MIME }));
    const alphaReject = expect(pAlpha).rejects.toMatchObject({ code: "DOCUMENT_OPEN_FAILED" });
    await onAlphaStart;
    await engine.load(new File([beta], "BETA.pptx", { type: PPTX_MIME }));
    releaseAlpha();
    await alphaReject;
    expect(engine.getState().document?.title).toBe("BETA");
    expect((await engine.getPageText(0)).fullText).toContain("BETA");
    expect((await engine.search("ALPHA")).matches).toHaveLength(0);
    const { canvas, calls: drawCalls } = makeFakeCanvas();
    await engine.renderPage(0, canvas, { scale: 1 });
    expect(drawCalls.filter((c) => c.fn === "fillText").map((c) => c.args[0])).toContain("BETA");
  });

  it("#569: respects a:gridCol widths and a:tr heights in table rendering and text spans", async () => {
    const pptx = makePptx({
      "ppt/presentation.xml": `<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/></Relationships>`,
      "ppt/slides/slide1.xml": `<p:sld><p:cSld><p:spTree>
        <p:graphicFrame>
          <p:xfrm><a:off x="609600" y="1397000"/><a:ext cx="7620000" cy="2032000"/></p:xfrm>
          <a:graphic><a:graphicData><a:tbl>
            <a:tblGrid><a:gridCol w="1270000"/><a:gridCol w="6350000"/></a:tblGrid>
            <a:tr h="508000"><a:tc><a:txBody><a:p><a:r><a:t>항목</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>엔진</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
            <a:tr h="1524000"><a:tc><a:txBody><a:p><a:r><a:t>행2</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>내용</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
          </a:tbl></a:graphicData></a:graphic>
        </p:graphicFrame>
      </p:spTree></p:cSld></p:sld>`,
    });
    const adapter = new PptxDocumentAdapter();
    await adapter.load({ bytes: pptx, fileName: "tbl.pptx", mimeType: PPTX_MIME }, {});
    const pageText = await adapter.getPageText(0);
    const col2 = pageText.spans.find((s) => s.text === "엔진");
    const row2 = pageText.spans.find((s) => s.text === "행2");
    // Text starts inside the default 5pt cell margin (#2879).
    expect((col2?.rect.left ?? 0) * 720).toBeCloseTo(153, 0);
    expect((row2?.rect.top ?? 0) * 405).toBeCloseTo(155, 0);
  });

  it("#570: preserves per-run font size, bold, and color within a single paragraph and supports cross-run search", async () => {
    const pptx = makePptx({
      "ppt/presentation.xml": `<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/></Relationships>`,
      "ppt/slides/slide1.xml": `<p:sld><p:cSld><p:spTree>
        <p:sp><p:txBody><a:p>
          <a:r><a:rPr sz="3200" b="1"><a:solidFill><a:srgbClr val="1e3a8a"/></a:solidFill></a:rPr><a:t>앞</a:t></a:r>
          <a:r><a:rPr sz="1200" b="0"><a:solidFill><a:srgbClr val="ff0000"/></a:solidFill></a:rPr><a:t>뒤</a:t></a:r>
        </a:p></p:txBody></p:sp>
      </p:spTree></p:cSld></p:sld>`,
    });
    const adapter = new PptxDocumentAdapter();
    await adapter.load({ bytes: pptx, fileName: "runs.pptx", mimeType: PPTX_MIME }, {});
    const { canvas, calls } = makeFakeCanvas();
    await adapter.renderPage(0, canvas, { scale: 1 });
    const textCalls = calls.filter((c) => c.fn === "fillText");
    expect(
      textCalls.some(
        (c) => c.args[0] === "앞" && c.font?.includes("700 32px") && c.fillStyle === "#1e3a8a",
      ),
    ).toBe(true);
    expect(
      textCalls.some(
        (c) => c.args[0] === "뒤" && c.font?.includes("400 12px") && c.fillStyle === "#ff0000",
      ),
    ).toBe(true);
    expect((await adapter.search("앞뒤")).matches).toHaveLength(1);
  });

  it("#609: inherits layout dark background, theme bg1 text color, fixed layout logo, bullets & a:br", async () => {
    const pptx = makePptx({
      "ppt/presentation.xml": `<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/></Relationships>`,
      "ppt/theme/theme1.xml": `<a:theme><a:themeElements><a:clrScheme name="Dark"><a:dk1><a:srgbClr val="0f172a"/></a:dk1><a:lt1><a:srgbClr val="ffffff"/></a:lt1></a:clrScheme></a:themeElements></a:theme>`,
      "ppt/slideMasters/slideMaster1.xml": `<p:sldMaster><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2"/><p:cSld><p:spTree/></p:cSld></p:sldMaster>`,
      "ppt/slideLayouts/slideLayout1.xml": `<p:sldLayout><p:cSld>
        <p:bg><p:bgPr><a:solidFill><a:srgbClr val="1f2937"/></a:solidFill></p:bgPr></p:bg>
        <p:spTree><p:sp><p:spPr><a:xfrm><a:off x="508000" y="4572000"/><a:ext cx="2540000" cy="381000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:rPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></a:rPr><a:t>ACME CORP</a:t></a:r></a:p></p:txBody></p:sp></p:spTree>
      </p:cSld></p:sldLayout>`,
      "ppt/slideLayouts/_rels/slideLayout1.xml.rels": `<Relationships><Relationship Id="rm" Target="../slideMasters/slideMaster1.xml"/></Relationships>`,
      "ppt/slides/_rels/slide1.xml.rels": `<Relationships><Relationship Id="rl" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`,
      "ppt/slides/slide1.xml": `<p:sld><p:cSld><p:spTree>
        <p:sp><p:txBody>
          <a:p><a:pPr><a:buChar char="•"/></a:pPr><a:r><a:rPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></a:rPr><a:t>첫 줄</a:t></a:r><a:br/><a:r><a:rPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></a:rPr><a:t>둘째 줄</a:t></a:r></a:p>
        </p:txBody></p:sp>
      </p:spTree></p:cSld></p:sld>`,
    });
    const pres = await parsePptxArchive(pptx, "theme.pptx");
    const slide = pres.slides[0];
    expect(slide?.backgroundColor).toBe("#1f2937");
    expect(slide?.textBoxes.some((b) => b.paragraphs[0]?.text === "ACME CORP")).toBe(true);
    const bodyPara = slide?.textBoxes.find((b) => b.paragraphs[0]?.text.includes("첫 줄"))
      ?.paragraphs[0];
    expect(bodyPara?.color).toBe("#ffffff");
    expect(bodyPara?.listMarker).toBe("•");
    expect(bodyPara?.text).toBe("첫 줄\n둘째 줄");
  });
});
