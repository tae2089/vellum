import { afterEach, describe, expect, it, vi } from "vitest";
import { parseDocxArchive } from "../src/adapters/docx/docx-parser.js";
import { tryParseDocxStreamWithWasm } from "../src/adapters/office-wasm-helpers.js";
import {
  DEFAULT_OOXML_WASM_THRESHOLD_BYTES,
  type OoxmlWasmExports,
  setOfficeWasmModule,
} from "../src/worker/office-wasm-bridge.js";

function createStoredZip(entries: Array<{ name: string; content: string }>): Uint8Array {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const body = enc.encode(entry.content);
    const lfh = new Uint8Array(30 + nameBytes.length + body.length);
    const lfhView = new DataView(lfh.buffer);
    lfhView.setUint32(0, 0x04034b50, true);
    lfhView.setUint16(4, 20, true);
    lfhView.setUint32(18, body.length, true);
    lfhView.setUint32(22, body.length, true);
    lfhView.setUint16(26, nameBytes.length, true);
    lfh.set(nameBytes, 30);
    lfh.set(body, 30 + nameBytes.length);
    localParts.push(lfh);
    const cd = new Uint8Array(46 + nameBytes.length);
    const cdView = new DataView(cd.buffer);
    cdView.setUint32(0, 0x02014b50, true);
    cdView.setUint32(20, body.length, true);
    cdView.setUint32(24, body.length, true);
    cdView.setUint16(28, nameBytes.length, true);
    cdView.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);
    offset += lfh.length;
  }
  const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, entries.length, true);
  eocdView.setUint16(10, entries.length, true);
  eocdView.setUint32(12, cdSize, true);
  eocdView.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + eocd.length);
  let pos = 0;
  for (const p of [...localParts, ...cdParts, eocd]) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

function makeDocxMock(docxJson: string): { mod: OoxmlWasmExports; fn: ReturnType<typeof vi.fn> } {
  const fn = vi.fn(() => 100);
  const mod: OoxmlWasmExports = {
    // biome-ignore lint/style/useNamingConvention: Emscripten heap mock
    HEAPU8: new Uint8Array(1024 * 1024),
    _malloc: () => 16,
    _free: () => {},
    // biome-ignore lint/style/useNamingConvention: Emscripten runtime method
    UTF8ToString: () => docxJson,
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_free_string: () => {},
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_parse_docx_stream_xml: fn,
  };
  return { mod, fn };
}

afterEach(() => {
  setOfficeWasmModule(null);
});

describe("Phase 53-2 — DOCX large WASM parity Part 2 (#1177, #1522, #1551, #1552, #1553, #1556, #1568)", () => {
  const pad = " ".repeat(DEFAULT_OOXML_WASM_THRESHOLD_BYTES + 256);

  it("#1522 & #1552: preserves image dimensions from WASM imageSizes instead of 360x220 fallback", () => {
    const json = JSON.stringify({
      title: "t",
      truncated: false,
      blocks: [
        {
          kind: "paragraph",
          runs: [],
          headingLevel: null,
          align: "left",
          imageRefs: ["rId1", "rId2"],
          imageSizes: [
            [100, 100],
            [240, 120],
          ],
        },
      ],
    });
    const rels = new Map([
      ["rId1", { target: "media/sq.png", type: "image" }],
      ["rId2", { target: "media/wide.png", type: "image" }],
    ]);
    const { mod, fn } = makeDocxMock(json);
    setOfficeWasmModule(mod);
    const blocks = tryParseDocxStreamWithWasm("t", `<w:body>${pad}</w:body>`, rels);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(blocks?.[0]).toMatchObject({ kind: "image", widthPt: 100, heightPt: 100 });
    expect(blocks?.[1]).toMatchObject({ kind: "image", widthPt: 240, heightPt: 120 });
  });

  it("#1177, #1551, #1553, #1556, #1568: routes rich tables, table drawings, OMML fractions, and charts to full TS parser", async () => {
    const { mod, fn } = makeDocxMock(JSON.stringify({ title: "t", truncated: false, blocks: [] }));
    setOfficeWasmModule(mod);

    for (const feature of [
      '<w:tbl><w:tblGrid><w:gridCol w:w="1000"/></w:tblGrid></w:tbl>',
      '<w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr></w:tc></w:tr></w:tbl>',
      "<w:tbl><w:tr><w:tc><w:p><w:r><w:drawing/></w:r></w:p></w:tc></w:tr></w:tbl>",
      "<w:tbl><w:tr><w:tc><w:p><w:hyperlink/></w:p></w:tc></w:tr></w:tbl>",
      "<m:oMath><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f></m:oMath>",
      '<c:chart r:id="rIdChart1"/>',
    ]) {
      expect(tryParseDocxStreamWithWasm("t", `<w:body>${feature}${pad}</w:body>`)).toBeNull();
    }
    expect(fn).not.toHaveBeenCalled();

    const docXml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
      <w:body>
        <w:tbl>
          <w:tblGrid><w:gridCol w:w="1000"/><w:gridCol w:w="2000"/></w:tblGrid>
          <w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:shd w:fill="FF0000"/></w:tcPr><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>HEAD</w:t></w:r></w:p></w:tc></w:tr>
          <w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr>
        </w:tbl>
        <w:p><m:oMath><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f></m:oMath></w:p>
        ${pad}
      </w:body>
    </w:document>`;
    const doc = await parseDocxArchive(
      createStoredZip([{ name: "word/document.xml", content: docXml }]),
      "rich-large.docx",
    );
    expect(fn).not.toHaveBeenCalled();
    const tbl = doc.blocks.find((b) => b.kind === "table");
    expect(tbl?.kind === "table" && tbl.colWidths).toEqual([50, 100]);
    expect(tbl?.kind === "table" && tbl.rows[0]?.[0]?.colSpan).toBe(2);
    expect(tbl?.kind === "table" && tbl.rows[0]?.[0]?.shading?.toLowerCase()).toBe("#ff0000");
    const mathPara = doc.blocks.find(
      (b) => b.kind === "paragraph" && b.runs.some((r) => r.text.includes("/")),
    );
    expect(mathPara?.kind === "paragraph" && mathPara.runs.map((r) => r.text).join("")).toContain(
      "a/b",
    );
  });
});
