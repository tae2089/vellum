import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decodeTiffPageWithMetadata,
  hasSkippedTiffThumbnailIfd,
  hasUnsupportedDxfWasmFeatures,
  isTiffPageSupportedByWasm,
  parseDxfEntitiesWithMetadata,
} from "../src/adapters/binary-wasm-helpers.js";
import { DocxDocumentAdapter } from "../src/adapters/docx/docx-adapter.js";
import { parseDocxArchive } from "../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import {
  hasRichDocxTableContent,
  hasUnsupportedDocxWasmFeatures,
  hasUnsupportedPptxWasmFeatures,
  tryParseDocxStreamWithWasm,
  tryParsePptxSlideWithWasm,
} from "../src/adapters/office-wasm-helpers.js";
import { parsePptxArchive } from "../src/adapters/pptx/pptx-parser.js";
import type { TiffPageDescriptor } from "../src/adapters/tiff-ifd.js";
import {
  type BinaryWasmExports,
  DEFAULT_BINARY_WASM_THRESHOLD_BYTES,
  setBinaryWasmModule,
} from "../src/worker/binary-wasm-bridge.js";
import {
  DEFAULT_OOXML_WASM_THRESHOLD_BYTES,
  lockOfficeParserPath,
  type OoxmlWasmExports,
  registerOfficeWasmInit,
  setOfficeWasmModule,
} from "../src/worker/office-wasm-bridge.js";

const enc = new TextEncoder();
const PAD = " ".repeat(DEFAULT_OOXML_WASM_THRESHOLD_BYTES + 256);

function makeOfficeMock() {
  const heap = new Uint8Array(1024 * 1024);
  const strings = new Map<number, string>();
  let nextPtr = 16;
  const write = (s: string) => {
    const ptr = nextPtr++;
    strings.set(ptr, s);
    return ptr;
  };
  const docxSpy = vi.fn(() =>
    write(
      JSON.stringify({
        title: "wasm-doc",
        truncated: false,
        blocks: [
          {
            kind: "paragraph",
            runs: [
              {
                text: "WASM_DOC",
                style: { bold: false, italic: false, underline: false, strike: false },
              },
            ],
            headingLevel: null,
            align: "left",
            imageRefs: [],
          },
        ],
      }),
    ),
  );
  const pptxSpy = vi.fn((slideIndex: number) =>
    write(
      JSON.stringify({
        slideIndex,
        textBoxes: [{ x: 0, y: 0, width: 100, height: 40, paragraphs: ["WASM_SLIDE"] }],
        tables: [],
        images: [],
        connectors: [],
      }),
    ),
  );
  const mod: OoxmlWasmExports = {
    // biome-ignore lint/style/useNamingConvention: Emscripten heap mock
    HEAPU8: heap,
    _malloc: () => nextPtr++,
    _free: () => {},
    // biome-ignore lint/style/useNamingConvention: Emscripten runtime method
    UTF8ToString: (ptr: number) => strings.get(ptr) ?? "",
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_free_string: (ptr: number) => {
      strings.delete(ptr);
    },
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_parse_docx_stream_xml: docxSpy,
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_parse_pptx_slide_xml: pptxSpy,
  };
  return { mod, docxSpy, pptxSpy };
}

function makeBinaryMock() {
  const heap = new Uint8Array(1024 * 1024);
  const strings = new Map<number, string>();
  let nextPtr = 32;
  const write = (s: string) => {
    const ptr = nextPtr++;
    strings.set(ptr, s);
    return ptr;
  };
  const dxfSpy = vi.fn(() =>
    write(
      JSON.stringify({
        entities: [{ kind: "line", layer: "0", x1: 0, y1: 0, x2: 10, y2: 0 }],
        layers: ["0"],
        truncated: false,
      }),
    ),
  );
  const tiffSpy = vi.fn(() =>
    write(
      JSON.stringify({
        pageIndex: 0,
        pageCount: 1,
        width: 1,
        height: 1,
        rgba: [12, 34, 56, 255],
      }),
    ),
  );
  const mod: BinaryWasmExports = {
    // biome-ignore lint/style/useNamingConvention: Emscripten heap mock
    HEAPU8: heap,
    _malloc: () => nextPtr++,
    _free: () => {},
    // biome-ignore lint/style/useNamingConvention: Emscripten runtime method
    UTF8ToString: (ptr: number) => strings.get(ptr) ?? "",
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_free_string: (ptr: number) => {
      strings.delete(ptr);
    },
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_parse_dxf_stream_json: dxfSpy,
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_decode_tiff_page_json: tiffSpy,
  };
  return { mod, dxfSpy, tiffSpy };
}

function buildDocx(bodyInner: string): Uint8Array {
  const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyInner}</w:body></w:document>`;
  return buildStoredZip([{ name: "word/document.xml", data: enc.encode(xml) }]);
}

function buildPptx(slideInner: string): Uint8Array {
  return buildStoredZip([
    {
      name: "ppt/presentation.xml",
      data: enc.encode(
        `<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="1" r:id="r1"/></p:sldIdLst></p:presentation>`,
      ),
    },
    {
      name: "ppt/_rels/presentation.xml.rels",
      data: enc.encode(
        `<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/></Relationships>`,
      ),
    },
    {
      name: "ppt/slides/slide1.xml",
      data: enc.encode(
        `<p:sld showMasterSp="0"><p:cSld><p:spTree>${slideInner}</p:spTree></p:cSld></p:sld>`,
      ),
    },
  ]);
}

function buildMiniTiff(newSubfileType?: number): Uint8Array {
  const hasSub = newSubfileType !== undefined;
  const count = hasSub ? 4 : 3;
  const buf = new Uint8Array(8 + 2 + count * 12 + 4);
  const dv = new DataView(buf.buffer);
  buf.set([0x49, 0x49, 42, 0], 0);
  dv.setUint32(4, 8, true);
  dv.setUint16(8, count, true);
  const entries: Array<[number, number, number, number]> = [
    ...(hasSub
      ? ([[254, 4, 1, newSubfileType ?? 0]] as Array<[number, number, number, number]>)
      : []),
    [256, 4, 1, 1],
    [257, 4, 1, 1],
    [259, 3, 1, 1],
  ];
  entries.forEach(([tag, ty, cnt, val], i) => {
    const off = 10 + i * 12;
    dv.setUint16(off, tag, true);
    dv.setUint16(off + 2, ty, true);
    dv.setUint32(off + 4, cnt, true);
    dv.setUint32(off + 8, val, true);
  });
  return buf;
}

afterEach(() => {
  setOfficeWasmModule(null);
  setBinaryWasmModule(null);
});

describe("Phase 100-1 (#1181): DOCX TS/WASM differential parity & gating", () => {
  it("gates hidden text, rich run/para props, anchors, line spacing, right indent, multi-para cells, and nested tables to TS", async () => {
    const { mod, docxSpy } = makeOfficeMock();
    setOfficeWasmModule(mod);

    const cases: Array<{ id: string; body: string }> = [
      {
        id: "w:vanish hidden text",
        body: `<w:p><w:r><w:t>OK</w:t></w:r><w:r><w:rPr><w:vanish/></w:rPr><w:t>HIDDEN</w:t></w:r></w:p>`,
      },
      {
        id: "w:webHidden text",
        body: `<w:p><w:r><w:rPr><w:webHidden/></w:rPr><w:t>WEB_HIDDEN</w:t></w:r></w:p>`,
      },
      {
        id: "w:highlight + w:vertAlign",
        body: `<w:p><w:r><w:rPr><w:highlight w:val="yellow"/><w:vertAlign w:val="superscript"/></w:rPr><w:t>2</w:t></w:r></w:p>`,
      },
      {
        id: "w:tabs + w:pBdr + line spacing + right indent",
        body: `<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs><w:pBdr/><w:spacing w:line="360" w:lineRule="auto"/><w:ind w:right="240"/></w:pPr><w:r><w:t>Tab</w:t><w:tab/><w:t>Row</w:t></w:r></w:p>`,
      },
      {
        id: "w:hyperlink w:anchor",
        body: `<w:p><w:hyperlink w:anchor="sec1"><w:r><w:t>Jump</w:t></w:r></w:hyperlink></w:p>`,
      },
      {
        id: "multi-paragraph table cell (금액 100 / 50원)",
        body: `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>금액 100</w:t></w:r></w:p><w:p><w:r><w:t>50원</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
      },
      {
        id: "nested table",
        body: `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Outer</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Inner</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:tc></w:tr></w:tbl>`,
      },
    ];

    for (const c of cases) {
      expect(hasUnsupportedDocxWasmFeatures(c.body), c.id).toBe(true);
      const small = await parseDocxArchive(buildDocx(c.body), "small.docx");
      const large = await parseDocxArchive(buildDocx(`${c.body}${PAD}`), "large.docx");
      expect(small.parserPath, c.id).toBe("ts");
      expect(large.parserPath, c.id).toBe("ts");
      expect(large.blocks, c.id).toEqual(small.blocks);
    }

    expect(
      hasRichDocxTableContent(
        "<w:tbl><w:tr><w:tc><w:p/></w:tc><w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl></w:tr></w:tbl>",
      ),
    ).toBe(true);
    expect(docxSpy).not.toHaveBeenCalled();

    // Multi-paragraph cell stays two separate paragraphs, never "금액 10050원".
    const cellDoc = await parseDocxArchive(
      buildDocx(
        `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>금액 100</w:t></w:r></w:p><w:p><w:r><w:t>50원</w:t></w:r></w:p></w:tc></w:tr></w:tbl>${PAD}`,
      ),
      "price.docx",
    );
    const tbl = cellDoc.blocks[0];
    expect(tbl?.kind).toBe("table");
    if (tbl?.kind === "table") {
      expect(tbl.rows[0]?.[0]?.paragraphs.map((p) => p.runs.map((r) => r.text).join(""))).toEqual([
        "금액 100",
        "50원",
      ]);
    }
  });

  it("records parserPath='wasm' on DOCX across parsed doc, adapter, and DocumentInfo (#3894)", async () => {
    const { mod, docxSpy } = makeOfficeMock();
    mod._vellum_rs_parse_docx_archive = () => {
      docxSpy();
      return mod._malloc(1);
    };
    const origUtf8 = mod.UTF8ToString;
    mod.UTF8ToString = (ptr: number) =>
      ptr === 0
        ? ""
        : JSON.stringify({
            ok: true,
            document: {
              title: "wasm-doc",
              addParagraphSpacing: false,
              pageSetup: {
                widthPt: 595,
                heightPt: 842,
                marginTop: 54,
                marginRight: 54,
                marginBottom: 54,
                marginLeft: 54,
                headers: { defaultText: "" },
                footers: { defaultText: "" },
              },
              blocks: [],
              headerText: "",
              footerText: "",
              headers: { defaultText: "" },
              footers: { defaultText: "" },
              comments: [],
              parserPath: "wasm",
            },
          });
    setOfficeWasmModule(mod);
    const bytes = buildDocx(`<w:p><w:r><w:t>Plain</w:t></w:r></w:p>${PAD}`);
    const adapter = new DocxDocumentAdapter();
    const info = await adapter.load(
      { bytes, fileName: "plain.docx", mimeType: "application/zip" },
      {},
    );
    expect(docxSpy).toHaveBeenCalledTimes(1);
    expect(adapter.parserPath).toBe("wasm");
    expect(info.parserPath).toBe("wasm");
    adapter.dispose();

    const smallAdapter = new DocxDocumentAdapter();
    const smallInfo = await smallAdapter.load(
      {
        bytes: buildDocx(`<w:p><w:r><w:t>Small</w:t></w:r></w:p>`),
        fileName: "small.docx",
        mimeType: "application/zip",
      },
      {},
    );
    expect(smallAdapter.parserPath).toBe("wasm");
    expect(smallInfo.parserPath).toBe("wasm");
    smallAdapter.dispose();
    mod.UTF8ToString = origUtf8;
  });

  it("waits for WASM init so open #1 and open #2 select the exact same deterministic path", async () => {
    const { mod, docxSpy } = makeOfficeMock();
    let resolveInit!: (loaded: boolean) => void;
    const initPromise = new Promise<boolean>((resolve) => {
      resolveInit = resolve;
    });
    registerOfficeWasmInit(initPromise);

    const bytes = buildDocx(`<w:p><w:r><w:t>Race</w:t></w:r></w:p>${PAD}`);
    const firstPromise = parseDocxArchive(bytes, "race1.docx");
    // Resolve WASM init while open #1 is already in flight.
    setOfficeWasmModule(mod);
    resolveInit(true);
    const first = await firstPromise;
    const second = await parseDocxArchive(bytes, "race2.docx");

    expect(first.parserPath).toBe("wasm");
    expect(second.parserPath).toBe("wasm");
    expect(first.blocks).toEqual(second.blocks);
    expect(docxSpy).toHaveBeenCalledTimes(2);

    // When locked to TS (e.g. WebKit/no-WASM), even a later module won't flip the path mid-session.
    setOfficeWasmModule(null);
    lockOfficeParserPath("ts");
    expect(tryParseDocxStreamWithWasm("t", `<w:body>${PAD}</w:body>`)).toBeNull();
    expect(tryParsePptxSlideWithWasm(0, `<p:sld>${PAD}</p:sld>`, "#ffffff")).toBeNull();
  });
});

describe("Phase 100-1 (#1181): PPTX, DXF, and TIFF parity gating & parserPath recording", () => {
  it("PPTX gates tabs, fields, hyperlinks, pPr, bodyPr, and dash styles while recording parserPath", async () => {
    const { mod, pptxSpy } = makeOfficeMock();
    setOfficeWasmModule(mod);

    for (const frag of [
      `<p:sp><p:txBody><a:p><a:r><a:t>A</a:t></a:r><a:tab/><a:r><a:t>B</a:t></a:r></a:p></p:txBody></p:sp>`,
      `<p:sp><p:txBody><a:p><a:fld id="1"><a:t>1</a:t></a:fld></a:p></p:txBody></p:sp>`,
      `<p:sp><p:txBody><a:bodyPr anchor="ctr"/><a:p><a:r><a:t>Hi</a:t></a:r></a:p></p:txBody></p:sp>`,
      `<p:sp><p:txBody><a:p><a:pPr marL="127000"/><a:r><a:t>Indent</a:t></a:r></a:p></p:txBody></p:sp>`,
    ]) {
      expect(hasUnsupportedPptxWasmFeatures(frag)).toBe(true);
      const small = await parsePptxArchive(buildPptx(frag), "s.pptx");
      const large = await parsePptxArchive(buildPptx(`${frag}${PAD}`), "l.pptx");
      expect(small.parserPath).toBe("ts");
      expect(large.parserPath).toBe("ts");
      expect(large.slides[0]).toEqual(small.slides[0]);
    }
    expect(pptxSpy).not.toHaveBeenCalled();

    const plainLarge = await parsePptxArchive(
      buildPptx(`<p:sp><p:txBody><a:p><a:r><a:t>Plain</a:t></a:r></a:p></p:txBody></p:sp>${PAD}`),
      "plain.pptx",
    );
    expect(plainLarge.parserPath).toBe("wasm");
    expect(pptxSpy).toHaveBeenCalledTimes(1);
  });

  it("DXF gates invisible, paper space, MTEXT chunks, bulge, rotation, align, escapes, BYBLOCK, and case-insensitive INSERT", () => {
    const { mod, dxfSpy } = makeBinaryMock();
    setBinaryWasmModule(mod);
    const padDxf = `\n999\n${"p".repeat(DEFAULT_BINARY_WASM_THRESHOLD_BYTES)}`;

    const gated = [
      "0\nLINE\n60\n1\n10\n0\n20\n0\n11\n5\n21\n5",
      "0\nLINE\n67\n1\n10\n0\n20\n0\n11\n5\n21\n5",
      "0\nMTEXT\n3\npart1\n1\npart2",
      "0\nLWPOLYLINE\n10\n0\n20\n0\n42\n0.5\n10\n10\n20\n0",
      "0\nTEXT\n10\n0\n20\n0\n40\n5\n50\n45\n1\nRot",
      "0\nMTEXT\n10\n0\n20\n0\n40\n5\n71\n5\n1\nCenter",
      "0\nLINE\n210\n0\n220\n1\n230\n0",
      "0\nLINE\n62\n0\n10\n0\n20\n0\n11\n1\n21\n1",
      "0\nTEXT\n10\n0\n20\n0\n1\n\\U+AC00 %%c50",
      "0\nBLOCK\n2\nDoor\n0\nENDBLK\n0\nINSERT\n2\nDOOR",
    ];
    for (const sample of gated) {
      expect(hasUnsupportedDxfWasmFeatures(sample), sample).toBe(true);
      const res = parseDxfEntitiesWithMetadata(`${sample}${padDxf}`, () => []);
      expect(res.parserPath, sample).toBe("ts");
    }
    expect(dxfSpy).not.toHaveBeenCalled();

    const plain = `0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n10\n21\n0\n0\nENDSEC\n0\nEOF${padDxf}`;
    expect(hasUnsupportedDxfWasmFeatures(plain)).toBe(false);
    const routed = parseDxfEntitiesWithMetadata(plain, () => []);
    expect(routed.parserPath).toBe("wasm");
    expect(dxfSpy).toHaveBeenCalledTimes(1);
  });

  it("TIFF gates WhiteIsZero, planar, FillOrder 2, predictor, tiles, palette, assoc alpha, bps!=8, and thumbnail IFDs", () => {
    const { mod, tiffSpy } = makeBinaryMock();
    setBinaryWasmModule(mod);
    const baseDesc: TiffPageDescriptor = {
      width: 1,
      height: 1,
      orientation: 1,
      compression: 1,
      predictor: 1,
      photometric: 2,
      planarConfiguration: 1,
      samplesPerPixel: 3,
      bitsPerSample: 8,
      offsets: [8],
      counts: [3],
      expectedBytes: 3,
      littleEndian: true,
    };
    const big = new Uint8Array(DEFAULT_BINARY_WASM_THRESHOLD_BYTES + 64);

    expect(isTiffPageSupportedByWasm(baseDesc)).toBe(true);
    expect(isTiffPageSupportedByWasm({ ...baseDesc, samplesPerPixel: 1, photometric: 1 })).toBe(
      true,
    );
    expect(isTiffPageSupportedByWasm({ ...baseDesc, samplesPerPixel: 1, photometric: 0 })).toBe(
      false,
    );
    expect(isTiffPageSupportedByWasm({ ...baseDesc, planarConfiguration: 2 })).toBe(false);
    expect(isTiffPageSupportedByWasm({ ...baseDesc, fillOrder: 2 })).toBe(false);
    expect(isTiffPageSupportedByWasm({ ...baseDesc, predictor: 2 })).toBe(false);
    expect(isTiffPageSupportedByWasm({ ...baseDesc, bitsPerSample: 16 })).toBe(false);
    expect(isTiffPageSupportedByWasm({ ...baseDesc, tileWidth: 16, tileLength: 16 })).toBe(false);
    expect(isTiffPageSupportedByWasm({ ...baseDesc, extraSamples: [1], samplesPerPixel: 4 })).toBe(
      false,
    );
    expect(hasSkippedTiffThumbnailIfd(buildMiniTiff(1))).toBe(true);
    expect(hasSkippedTiffThumbnailIfd(buildMiniTiff(0))).toBe(false);

    const gatedRes = decodeTiffPageWithMetadata(
      big,
      { ...baseDesc, planarConfiguration: 2 },
      0,
      () => ({ width: 1, height: 1, rgba: new Uint8ClampedArray([1, 2, 3, 255]) }),
    );
    expect(gatedRes.parserPath).toBe("ts");
    expect(tiffSpy).not.toHaveBeenCalled();

    const okRes = decodeTiffPageWithMetadata(big, baseDesc, 0, () => ({
      width: 1,
      height: 1,
      rgba: new Uint8ClampedArray([0, 0, 0, 255]),
    }));
    expect(okRes.parserPath).toBe("wasm");
    expect(Array.from(okRes.rgba)).toEqual([12, 34, 56, 255]);
    expect(tiffSpy).toHaveBeenCalledTimes(1);
  });
});
