import { afterEach, describe, expect, it } from "vitest";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { tryParsePptxSlideWithWasm } from "../src/adapters/office-wasm-helpers.js";
import { parsePptxArchive } from "../src/adapters/pptx/pptx-parser.js";
import { type OoxmlWasmExports, setOfficeWasmModule } from "../src/worker/office-wasm-bridge.js";

const PAD = `<!-- ${"x".repeat(66_000)} -->`;
const enc = new TextEncoder();

function installSentinelWasm() {
  let called = 0;
  const strings = new Map<number, string>();
  let nextPtr = 16;
  const writeString = (s: string) => {
    const ptr = nextPtr++;
    strings.set(ptr, s);
    return ptr;
  };
  const mod = {
    // biome-ignore lint/style/useNamingConvention: Emscripten WASM C ABI export
    HEAPU8: new Uint8Array(256 * 1024),
    _malloc: () => nextPtr++,
    _free: () => {},
    // biome-ignore lint/style/useNamingConvention: Emscripten WASM C ABI export
    _vellum_rs_free_string: () => {},
    stringToUTF8: () => {},
    lengthBytesUTF8: (s: string) => s.length,
    // biome-ignore lint/style/useNamingConvention: Emscripten WASM C ABI export
    UTF8ToString: (ptr: number) => strings.get(ptr) ?? "",
    // biome-ignore lint/style/useNamingConvention: Emscripten WASM C ABI export
    _vellum_rs_parse_pptx_slide_xml: () => {
      called += 1;
      return writeString(
        JSON.stringify({
          slideIndex: 0,
          textBoxes: [{ x: 0, y: 0, width: 10, height: 10, paragraphs: ["WRONG_WASM"] }],
          tables: [],
          images: [],
          connectors: [],
        }),
      );
    },
  } as unknown as OoxmlWasmExports;
  setOfficeWasmModule(mod);
  return () => called;
}

function buildMinimalPptx(slideXml: string): Uint8Array {
  const layoutXml = `<?xml version="1.0" encoding="UTF-8"?>
<p:sldLayout xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title PH"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="635000" y="381000"/><a:ext cx="7620000" cy="1143000"/></a:xfrm></p:spPr></p:sp>
  </p:spTree></p:cSld>
</p:sldLayout>`;
  const masterXml = `<?xml version="1.0" encoding="UTF-8"?>
<p:sldMaster xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree/></p:cSld>
</p:sldMaster>`;
  const themeXml = `<?xml version="1.0" encoding="UTF-8"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <a:themeElements><a:clrScheme name="Office">
    <a:dk1><a:srgbClr val="111111"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
    <a:dk2><a:srgbClr val="1F497D"/></a:dk2><a:lt2><a:srgbClr val="EEECE1"/></a:lt2>
    <a:accent1><a:srgbClr val="ED7D31"/></a:accent1><a:accent2><a:srgbClr val="4472C4"/></a:accent2>
    <a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4>
    <a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6>
    <a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
  </a:clrScheme></a:themeElements>
</a:theme>`;
  const presXml = `<?xml version="1.0" encoding="UTF-8"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldSz cx="9144000" cy="6858000"/><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
</p:presentation>`;
  const presRels = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>`;
  const slideRels = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`;
  const layoutRels = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="../slideMasters/slideMaster1.xml"/></Relationships>`;
  return buildStoredZip(
    [
      { name: "ppt/presentation.xml", data: presXml },
      { name: "ppt/_rels/presentation.xml.rels", data: presRels },
      { name: "ppt/slides/slide1.xml", data: slideXml },
      { name: "ppt/slides/_rels/slide1.xml.rels", data: slideRels },
      { name: "ppt/slideLayouts/slideLayout1.xml", data: layoutXml },
      { name: "ppt/slideLayouts/_rels/slideLayout1.xml.rels", data: layoutRels },
      { name: "ppt/slideMasters/slideMaster1.xml", data: masterXml },
      { name: "ppt/theme/theme1.xml", data: themeXml },
    ].map((e) => ({ name: e.name, data: enc.encode(e.data) })),
  );
}

afterEach(() => {
  setOfficeWasmModule(null);
});

describe("Phase 50-1 PPTX <64KB vs >=64KB parity (showMasterSp=0)", () => {
  it("falls back to TS parser for placeholders, hidden shapes, line breaks/bullets/align, tables, connectors, and extLst", async () => {
    const getCalls = installSentinelWasm();
    const cases: { id: string; body: string }[] = [
      {
        id: "#1562 placeholder",
        body: `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:p><a:r><a:t>Title Text</a:t></a:r></a:p></p:txBody></p:sp>`,
      },
      {
        id: "#1563 hidden shape",
        body: `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Secret" hidden="1"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="635000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>SECRET</a:t></a:r></a:p></p:txBody></p:sp>`,
      },
      {
        id: "#1564 br/bullet/align",
        body: `<p:sp><p:nvSpPr><p:cNvPr id="4" name="Txt"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="127000" y="127000"/><a:ext cx="2540000" cy="1270000"/></a:xfrm></p:spPr><p:txBody><a:p><a:pPr algn="ctr"><a:buChar char="•"/></a:pPr><a:r><a:t>LINE1</a:t></a:r><a:br/><a:r><a:t>LINE2</a:t></a:r></a:p><a:p><a:endParaRPr/></a:p><a:p><a:r><a:t>AFTER</a:t></a:r></a:p></p:txBody></p:sp>`,
      },
      {
        id: "#1565 + #1546 table with col widths, merge, fill, extLst",
        body: `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="5" name="Tbl"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="127000" y="127000"/><a:ext cx="5080000" cy="1270000"/></p:xfrm><a:graphic><a:graphicData><a:tbl><a:tblGrid><a:gridCol w="2286000"><a:extLst><a:ext uri="{9D8B030D-6E8A-4147-A177-3AD203B41FA5}"><a16:colId val="1"/></a:ext></a:extLst></a:gridCol><a:gridCol w="762000"/><a:gridCol w="762000"/></a:tblGrid><a:tr h="381000"><a:tc gridSpan="2"><a:txBody><a:p><a:r><a:t>Merged</a:t></a:r></a:p></a:txBody><a:tcPr><a:solidFill><a:srgbClr val="00AA00"/></a:solidFill></a:tcPr></a:tc><a:tc hMerge="1"/><a:tc><a:txBody><a:p><a:r><a:t>P1</a:t></a:r></a:p><a:p><a:r><a:t>P2</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`,
      },
      {
        id: "#1566 flipped connector with schemeClr and arrow",
        body: `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="6" name="Cxn"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr><a:xfrm flipV="1"><a:off x="127000" y="127000"/><a:ext cx="1270000" cy="635000"/></a:xfrm><a:ln w="25400"><a:solidFill><a:schemeClr val="accent1"/></a:solidFill><a:tailEnd type="triangle"/></a:ln></p:spPr></p:cxnSp>`,
      },
    ];

    for (const c of cases) {
      const smallXml = `<p:sld showMasterSp="0"><p:cSld><p:spTree>${c.body}</p:spTree></p:cSld></p:sld>`;
      const largeXml = `<p:sld showMasterSp="0"><p:cSld><p:spTree>${c.body}</p:spTree></p:cSld>${PAD}</p:sld>`;
      const small = await parsePptxArchive(buildMinimalPptx(smallXml), "small.pptx");
      const large = await parsePptxArchive(buildMinimalPptx(largeXml), "large.pptx");
      expect(large.slides[0], c.id).toEqual(small.slides[0]);
    }
    expect(getCalls()).toBe(0);
    // Plain large slide with no unsupported features still routes to WASM.
    const plain = tryParsePptxSlideWithWasm(0, `<p:sld>${PAD}</p:sld>`, "#ffffff");
    expect(plain?.title).toBe("WRONG_WASM");
    expect(getCalls()).toBe(1);
  });
});
