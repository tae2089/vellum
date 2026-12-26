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

describe("Phase 53-1 — DOCX large WASM routing & parity (#1175, #1176, #1178, #1185, #1550, #1554, #1555)", () => {
  const pad = " ".repeat(DEFAULT_OOXML_WASM_THRESHOLD_BYTES + 256);

  it("#1178: maps indentLeft, firstLineIndent, spaceBefore, spaceAfter from WASM paragraph JSON", () => {
    const json = JSON.stringify({
      title: "t",
      truncated: false,
      blocks: [
        {
          kind: "paragraph",
          runs: [
            {
              text: "Total",
              style: { bold: false, italic: false, underline: false, strike: false },
            },
          ],
          headingLevel: null,
          align: "left",
          imageRefs: [],
          indentLeft: 72,
          firstLineIndent: 12,
          spaceBefore: 18,
          spaceAfter: 12,
        },
      ],
    });
    const { mod, fn } = makeDocxMock(json);
    setOfficeWasmModule(mod);
    const blocks = tryParseDocxStreamWithWasm("t", `<w:body>${pad}</w:body>`);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(blocks?.[0]).toMatchObject({
      kind: "paragraph",
      indentLeft: 72,
      firstLineIndent: 12,
      spaceBefore: 18,
      spaceAfter: 12,
    });
  });

  it("#1185 & #1550: routes numbering, textboxes, and styled docs to full TS parser for exact parity", async () => {
    const { mod, fn } = makeDocxMock(JSON.stringify({ title: "t", truncated: false, blocks: [] }));
    setOfficeWasmModule(mod);

    expect(
      tryParseDocxStreamWithWasm(
        "t",
        `<w:body><w:p><w:pPr><w:numPr/></w:pPr></w:p>${pad}</w:body>`,
      ),
    ).toBeNull();
    expect(tryParseDocxStreamWithWasm("t", `<w:body><w:txbxContent/>${pad}</w:body>`)).toBeNull();
    expect(
      tryParseDocxStreamWithWasm(
        "t",
        `<w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr></w:p>${pad}</w:body>`,
        undefined,
        true,
      ),
    ).toBeNull();
    expect(fn).not.toHaveBeenCalled();

    const docxBytes = createStoredZip([
      {
        name: "word/styles.xml",
        content:
          '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Heading1"><w:rPr><w:b/><w:sz w:val="40"/></w:rPr></w:style></w:styles>',
      },
      {
        name: "word/document.xml",
        content: `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>제목</w:t></w:r></w:p><w:p><w:r><w:t>본문</w:t></w:r></w:p>${pad}</w:body></w:document>`,
      },
    ]);
    const doc = await parseDocxArchive(docxBytes, "styled.docx");
    expect(fn).not.toHaveBeenCalled();
    expect(doc.blocks[0]?.kind === "paragraph" && doc.blocks[0].headingLevel).toBe(1);
    expect(doc.blocks[0]?.kind === "paragraph" && doc.blocks[0].runs[0]?.style.fontSize).toBe(20);
    expect(doc.blocks[0]?.kind === "paragraph" && doc.blocks[0].runs[0]?.style.bold).toBe(true);
    expect(doc.blocks[1]?.kind === "paragraph" && doc.blocks[1].headingLevel).toBeNull();
  });

  it("#1175, #1176, #1554, #1555: preserves tabs, line breaks, page breaks, noBreakHyphen, and empty paras on TS path", async () => {
    const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
      <w:p><w:r><w:t>10</w:t><w:tab/><w:t>20</w:t><w:br/><w:t>30</w:t></w:r></w:p>
      <w:p><w:r><w:t>A</w:t><w:noBreakHyphen/><w:t>B</w:t></w:r></w:p>
      <w:p></w:p>
      <w:p/>
      <w:p><w:r><w:t>FIRST</w:t><w:br w:type="page"/><w:t>SECOND</w:t></w:r></w:p>
    </w:body></w:document>`;
    const doc = await parseDocxArchive(
      createStoredZip([{ name: "word/document.xml", content: xml }]),
      "small.docx",
    );
    expect(
      doc.blocks[0]?.kind === "paragraph" && doc.blocks[0].runs.map((r) => r.text).join(""),
    ).toBe("10\t20\n30");
    expect(
      doc.blocks[1]?.kind === "paragraph" && doc.blocks[1].runs.map((r) => r.text).join(""),
    ).toBe("A-B");
    expect(doc.blocks[2]?.kind).toBe("paragraph");
    expect(doc.blocks[3]?.kind).toBe("paragraph");
    expect(doc.blocks.some((b) => b.kind === "pageBreak")).toBe(true);
  });
});
