import { describe, expect, it } from "vitest";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { applyGroupMeta } from "../src/adapters/pptx/pptx-group.js";
import { parsePptxArchive } from "../src/adapters/pptx/pptx-parser.js";
import { renderPptxSlideToCanvas } from "../src/adapters/pptx/pptx-renderer.js";
import {
  parseGradientFill,
  parseThemeColors,
  resolveDrawingColor,
} from "../src/adapters/pptx/pptx-theme.js";

const enc = new TextEncoder();

function buildPptx(files: Readonly<Record<string, string | Uint8Array>>): Uint8Array {
  return buildStoredZip(
    Object.entries(files).map(([name, body]) => ({
      name,
      data: typeof body === "string" ? enc.encode(body) : body,
    })),
  );
}

describe("Phase 50-2 PPTX shapes, flips, themes, gradients, images & media", () => {
  it("#1573 flips only the shape path while keeping text upright (no scale(-1,1) on text)", async () => {
    const scaleCallsBeforeText: Array<[number, number]> = [];
    let currentScale: [number, number] = [1, 1];
    const scaleStack: Array<[number, number]> = [];
    const ctx = {
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      textBaseline: "top",
      textAlign: "left",
      save: () => scaleStack.push([...currentScale]),
      restore: () => {
        currentScale = scaleStack.pop() ?? [1, 1];
      },
      translate: () => {},
      rotate: () => {},
      scale: (sx: number, sy: number) => {
        currentScale = [currentScale[0] * sx, currentScale[1] * sy];
      },
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      rect: () => {},
      fillRect: () => {},
      fill: () => {},
      stroke: () => {},
      fillText: () => scaleCallsBeforeText.push([...currentScale]),
    } as unknown as CanvasRenderingContext2D;
    const canvas = { style: {}, width: 0, height: 0, getContext: () => ctx } as HTMLCanvasElement;
    const slide = {
      slideIndex: 0,
      title: "flipH",
      backgroundColor: "#ffffff",
      textBoxes: [
        {
          x: 40,
          y: 40,
          width: 120,
          height: 60,
          shapeType: "rightArrow",
          fillColor: "#2563eb",
          flipH: true,
          paragraphs: [{ text: "flipH", fontSize: 16, bold: false, color: "#fff", align: "left" }],
        },
      ],
      images: [],
      tables: [],
    };
    await renderPptxSlideToCanvas(
      slide,
      { title: "t", slideWidthPt: 720, slideHeightPt: 540, slides: [slide], media: new Map() },
      canvas,
      { scale: 1, devicePixelRatio: 1 },
      new Map(),
    );
    expect(scaleCallsBeforeText[0]).toEqual([1, 1]);
  });

  it("#1518 negates child rotation inside single-axis flipped groups and keeps double-flipped sum", () => {
    const base = {
      offX: 0,
      offY: 0,
      chOffX: 0,
      chOffY: 0,
      scaleX: 1,
      scaleY: 1,
      extW: 100,
      extH: 100,
      rot: 0,
      flipH: false,
      flipV: false,
    };
    expect(applyGroupMeta({ rot: 30 }, { ...base, flipH: true }).rot).toBe(-30);
    expect(applyGroupMeta({ rot: 30 }, { ...base, flipV: true }).rot).toBe(-30);
    expect(applyGroupMeta({ rot: 30 }, { ...base, flipH: true, flipV: true }).rot).toBe(30);
    expect(applyGroupMeta({ rot: 30 }, { ...base, flipH: true, rot: 10 }).rot).toBe(-20);
  });

  it("#1572 + #1456 resolves lumMod/lumOff/tint/shade/alpha colors, gradients, dash styles, and preset shapes", () => {
    const theme = parseThemeColors(
      `<a:theme><a:themeElements><a:clrScheme name="Custom">
        <a:dk1><a:srgbClr val="111111"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
        <a:accent1><a:srgbClr val="4472C4"/></a:accent1>
      </a:clrScheme></a:themeElements></a:theme>`,
    );
    expect(
      resolveDrawingColor('<a:schemeClr val="bg1"><a:lumMod val="85000"/></a:schemeClr>', theme),
    ).toBe("#d9d9d9");
    const lightAccent = resolveDrawingColor(
      '<a:schemeClr val="accent1"><a:lumMod val="60000"/><a:lumOff val="40000"/></a:schemeClr>',
      theme,
    );
    expect(lightAccent).not.toBe("#4472c4");
    expect(
      resolveDrawingColor('<a:srgbClr val="FF0000"><a:alpha val="30000"/></a:srgbClr>', theme),
    ).toBe("rgba(255, 0, 0, 0.3)");
    const grad = parseGradientFill(
      `<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst><a:lin ang="5400000"/></a:gradFill>`,
      theme,
    );
    expect(grad?.angleDeg).toBe(90);
    expect(grad?.stops).toEqual([
      { pos: 0, color: "#ff0000" },
      { pos: 1, color: "#0000ff" },
    ]);
  });

  it("#1456 uses second master theme, #1475 supports >50%/negative srcRect & bg/shape blipFill & OLE fallback, #1452 skips unreferenced huge video", async () => {
    const zip = buildPptx({
      "ppt/presentation.xml": `<p:presentation><p:sldSz cx="9144000" cy="6858000"/><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>`,
      "ppt/theme/theme1.xml": `<a:theme><a:themeElements><a:clrScheme><a:accent1><a:srgbClr val="FF0000"/></a:accent1></a:clrScheme></a:themeElements></a:theme>`,
      "ppt/theme/theme2.xml": `<a:theme><a:themeElements><a:clrScheme><a:accent1><a:srgbClr val="00AA55"/></a:accent1></a:clrScheme></a:themeElements></a:theme>`,
      "ppt/slideMasters/slideMaster1.xml": `<p:sldMaster><p:cSld><p:spTree/></p:cSld></p:sldMaster>`,
      "ppt/slideMasters/_rels/slideMaster1.xml.rels": `<Relationships><Relationship Id="rIdT" Target="../theme/theme2.xml"/></Relationships>`,
      "ppt/slideLayouts/slideLayout1.xml": `<p:sldLayout><p:cSld><p:spTree/></p:cSld></p:sldLayout>`,
      "ppt/slideLayouts/_rels/slideLayout1.xml.rels": `<Relationships><Relationship Id="rIdM" Target="../slideMasters/slideMaster1.xml"/></Relationships>`,
      "ppt/slides/_rels/slide1.xml.rels": `<Relationships>
        <Relationship Id="rIdL" Target="../slideLayouts/slideLayout1.xml"/>
        <Relationship Id="rIdBg" Target="../media/bg.png"/>
        <Relationship Id="rIdImg" Target="../media/crop.png"/>
        <Relationship Id="rIdOle" Target="../media/ole.png"/>
      </Relationships>`,
      "ppt/slides/slide1.xml": `<p:sld><p:cSld>
        <p:bg><p:bgPr><a:blipFill><a:blip r:embed="rIdBg"/></a:blipFill></p:bgPr></p:bg>
        <p:spTree>
          <p:sp><p:nvSpPr><p:cNvPr id="2" name="Box"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
            <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="635000"/></a:xfrm>
              <a:prstGeom prst="diamond"/><a:solidFill><a:schemeClr val="accent1"/></a:solidFill>
              <a:ln w="25400"><a:solidFill><a:srgbClr val="000000"/></a:solidFill><a:prstDash val="dash"/></a:ln>
            </p:spPr></p:sp>
          <p:pic><p:nvPicPr><p:cNvPr id="3" name="Crop"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
            <p:blipFill><a:blip r:embed="rIdImg"/><a:srcRect l="60000" t="-10000" r="0" b="0"/></p:blipFill>
            <p:spPr><a:xfrm><a:off x="1270000" y="0"/><a:ext cx="1270000" cy="635000"/></a:xfrm></p:spPr></p:pic>
          <p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="OLE"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
            <p:xfrm><a:off x="2540000" y="0"/><a:ext cx="1270000" cy="635000"/></p:xfrm>
            <a:graphic><a:graphicData><p:oleObj/><a:blip r:embed="rIdOle"/></a:graphicData></a:graphic></p:graphicFrame>
        </p:spTree></p:cSld></p:sld>`,
      "ppt/media/bg.png": new Uint8Array([137, 80, 78, 71]),
      "ppt/media/crop.png": new Uint8Array([137, 80, 78, 71]),
      "ppt/media/ole.png": new Uint8Array([137, 80, 78, 71]),
      // Unreferenced 33MB-like video stub (only skipped because never referenced)
      "ppt/media/video1.mp4": new Uint8Array([0, 0, 0, 24]),
    });

    const pres = await parsePptxArchive(zip, "rich.pptx");
    const slide = pres.slides[0];
    expect(slide?.backgroundImagePath).toBe("ppt/media/bg.png");
    expect(slide?.textBoxes[0]?.shapeType).toBe("diamond");
    expect(slide?.textBoxes[0]?.fillColor).toBe("#00aa55"); // theme2.xml accent1!
    expect(slide?.textBoxes[0]?.dashStyle).toBe("dash");
    expect(slide?.images[0]?.srcRect).toEqual({ l: 0.6, t: -0.1, r: 0, b: 0 });
    expect(slide?.images[1]?.mediaPath).toBe("ppt/media/ole.png");
    expect(pres.media.has("ppt/media/video1.mp4")).toBe(false);
    expect(pres.media.has("ppt/media/bg.png")).toBe(true);
  });

  it("#1452 skips a >32MB embedded video with a warning while opening remaining slides", async () => {
    const bigVideo = new Uint8Array(34 * 1024 * 1024);
    const zip = buildPptx({
      "ppt/presentation.xml": `<p:presentation><p:sldSz cx="9144000" cy="6858000"/><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>`,
      "ppt/slides/slide1.xml": `<p:sld><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="1" name="T"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="635000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>Slide OK</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
      "ppt/media/video.mp4": bigVideo,
    });
    const pres = await parsePptxArchive(zip, "with-video.pptx");
    expect(pres.slides).toHaveLength(1);
    expect(pres.slides[0]?.title).toBe("Slide OK");
    expect(pres.media.has("ppt/media/video.mp4")).toBe(false);
    expect(pres.warnings?.some((w) => w.includes("video.mp4"))).toBe(true);
  });
});
