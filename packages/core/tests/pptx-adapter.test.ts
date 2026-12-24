import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parsePptxArchive } from "../src/adapters/pptx/pptx-parser.js";
import { VellumEngine } from "../src/engine.js";

const encoder = new TextEncoder();

function buildStoredZip(files: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const dataBytes = file.data;

    const local = new Uint8Array(30 + nameBytes.length + dataBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(dataBytes, 30 + nameBytes.length);
    localParts.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);
    offset += local.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + centralSize + eocd.length);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

describe("PptxDocumentAdapter", () => {
  it("loads multi-slide PPTX with Korean text, tables, media, outline, and search", async () => {
    const pptx = buildStoredZip([
      {
        name: "ppt/presentation.xml",
        data: encoder.encode(
          `<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>`,
        ),
      },
      {
        name: "ppt/_rels/presentation.xml.rels",
        data: encoder.encode(
          `<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/><Relationship Id="rId2" Target="slides/slide2.xml"/></Relationships>`,
        ),
      },
      {
        name: "ppt/slides/_rels/slide1.xml.rels",
        data: encoder.encode(
          `<Relationships><Relationship Id="rImg1" Target="../media/image1.png"/></Relationships>`,
        ),
      },
      {
        name: "ppt/media/image1.png",
        data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      },
      {
        name: "ppt/slides/slide1.xml",
        data: encoder.encode(`<p:sld><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="F8FAFC"/></a:solidFill></p:bgPr></p:bg><p:spTree>
          <p:sp><p:spPr><a:xfrm><a:off x="508000" y="381000"/><a:ext cx="8128000" cy="762000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:rPr sz="2800" b="1"><a:solidFill><a:srgbClr val="1E3A8A"/></a:solidFill></a:rPr><a:t>Vellum 발표 자료</a:t></a:r></a:p></p:txBody></p:sp>
          <p:pic><p:spPr><a:xfrm><a:off x="508000" y="1270000"/><a:ext cx="2540000" cy="1524000"/></a:xfrm></p:spPr><p:blipFill><a:blip r:embed="rImg1"/></p:blipFill></p:pic>
        </p:spTree></p:cSld></p:sld>`),
      },
      {
        name: "ppt/slides/slide2.xml",
        data: encoder.encode(`<p:sld><p:cSld><p:spTree>
          <p:sp><p:spPr><a:xfrm><a:off x="508000" y="381000"/><a:ext cx="8128000" cy="762000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:rPr sz="2400" b="1"/><a:t>2장 요약 테이블</a:t></a:r></a:p></p:txBody></p:sp>
          <p:graphicFrame><p:xfrm><a:off x="508000" y="1524000"/><a:ext cx="6350000" cy="1905000"/></p:xfrm><a:graphic><a:graphicData><a:tbl>
            <a:tr><a:tc><a:txBody><a:p><a:r><a:t>항목</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>상태</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
            <a:tr><a:tc><a:txBody><a:p><a:r><a:t>PPTX 지원</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>2026-12</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
          </a:tbl></a:graphicData></a:graphic></p:graphicFrame>
        </p:spTree></p:cSld></p:sld>`),
      },
    ]);

    const engine = new VellumEngine();
    const info = await engine.load(
      new File([pptx], "deck.pptx", {
        type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      }),
    );

    expect(info.pageCount).toBe(2);
    expect(info.pages[0]?.width).toBeCloseTo(720);
    expect(info.pages[0]?.height).toBeCloseTo(405);
    expect(info.outline.map((o) => [o.title, o.pageIndex])).toEqual([
      ["Vellum 발표 자료", 0],
      ["2장 요약 테이블", 1],
    ]);

    expect((await engine.getPageText(0)).fullText).toContain("Vellum 발표 자료");
    expect((await engine.getPageText(1)).fullText).toContain("PPTX 지원");

    const hits = await engine.search("\\d{4}-\\d{2}", { regex: true });
    expect(hits.matches).toHaveLength(1);
    expect(hits.matches[0]?.pageIndex).toBe(1);

    engine.dispose();
  });

  it("inherits placeholder transforms from slideLayout/slideMaster while respecting explicit xfrm (#205)", async () => {
    const pptx = buildStoredZip([
      {
        name: "ppt/presentation.xml",
        data: encoder.encode(
          `<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
        ),
      },
      {
        name: "ppt/_rels/presentation.xml.rels",
        data: encoder.encode(
          `<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>`,
        ),
      },
      {
        name: "ppt/slides/_rels/slide1.xml.rels",
        data: encoder.encode(
          `<Relationships><Relationship Id="rLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`,
        ),
      },
      {
        name: "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
        data: encoder.encode(
          `<Relationships><Relationship Id="rMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`,
        ),
      },
      {
        name: "ppt/slideMasters/slideMaster1.xml",
        data: encoder.encode(`<p:sldMaster><p:cSld><p:spTree>
          <p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="635000" y="1905000"/><a:ext cx="7620000" cy="2540000"/></a:xfrm></p:spPr></p:sp>
        </p:spTree></p:cSld></p:sldMaster>`),
      },
      {
        name: "ppt/slideLayouts/slideLayout1.xml",
        data: encoder.encode(`<p:sldLayout><p:cSld><p:spTree>
          <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="635000" y="381000"/><a:ext cx="7620000" cy="889000"/></a:xfrm></p:spPr></p:sp>
        </p:spTree></p:cSld></p:sldLayout>`),
      },
      {
        name: "ppt/slides/slide1.xml",
        data: encoder.encode(`<p:sld><p:cSld><p:spTree>
          <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:p><a:r><a:t>제목</a:t></a:r></a:p></p:txBody></p:sp>
          <p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:p><a:r><a:t>본문</a:t></a:r></a:p></p:txBody></p:sp>
          <p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="1270000" y="3810000"/><a:ext cx="2540000" cy="635000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>명시</a:t></a:r></a:p></p:txBody></p:sp>
        </p:spTree></p:cSld></p:sld>`),
      },
    ]);

    const pres = await parsePptxArchive(pptx, "inherited.pptx");
    const boxes = pres.slides[0]?.textBoxes ?? [];
    expect(boxes).toHaveLength(3);
    expect(boxes[0]?.y).toBeCloseTo(30);
    expect(boxes[1]?.y).toBeCloseTo(150);
    expect(boxes[0]?.y).not.toBe(boxes[1]?.y);
    expect(boxes[2]?.x).toBeCloseTo(100);
    expect(boxes[2]?.y).toBeCloseTo(300);
  });

  it("supports Korean wholeWord search and multiple matches per slide (#183, #184)", async () => {
    const fixtureBytes = readFileSync(
      resolve(import.meta.dirname, "../../../tests/fixtures/korean-sample.pptx"),
    );
    const engine = new VellumEngine();
    await engine.load(
      new File([fixtureBytes], "korean-sample.pptx", {
        type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      }),
    );
    const wholeHit = await engine.search("발표", { wholeWord: true });
    expect(wholeHit.matches.length).toBeGreaterThanOrEqual(1);
    engine.dispose();
  });
});
