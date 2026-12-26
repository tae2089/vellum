import { afterEach, describe, expect, it, vi } from "vitest";
import { DocxDocumentAdapter } from "../src/adapters/docx/docx-adapter.js";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { PptxDocumentAdapter } from "../src/adapters/pptx/pptx-adapter.js";
import { XlsxDocumentAdapter } from "../src/adapters/xlsx/xlsx-adapter.js";

const adapters = {
  docx: DocxDocumentAdapter,
  pptx: PptxDocumentAdapter,
  xlsx: XlsxDocumentAdapter,
};

function relationship(target: string, type: string) {
  return `<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/></Relationships>`;
}

// Each pair uses identical ZIP paths and distinct images, as real OOXML editors do.
function source(format: keyof typeof adapters, color: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="${color}"/></svg>`;
  const files = {
    docx: {
      "word/document.xml": `<w:document><w:body><w:p><w:r><w:drawing>
        <a:blip r:embed="rId1"/></w:drawing></w:r></w:p></w:body></w:document>`,
      "word/_rels/document.xml.rels": relationship("media/image.svg", "image"),
      "word/media/image.svg": svg,
    },
    pptx: {
      "ppt/presentation.xml": `<p:presentation><p:sldSz cx="9144000" cy="5143500"/>
        <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": relationship("slides/slide1.xml", "slide"),
      "ppt/slides/slide1.xml": `<p:sld><p:cSld><p:spTree><p:pic>
        <p:blipFill><a:blip r:embed="rId1"/></p:blipFill></p:pic></p:spTree></p:cSld></p:sld>`,
      "ppt/slides/_rels/slide1.xml.rels": relationship("../media/image.svg", "image"),
      "ppt/media/image.svg": svg,
    },
    xlsx: {
      "xl/workbook.xml":
        '<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels": relationship("worksheets/sheet1.xml", "worksheet"),
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>
        <drawing r:id="rId1"/></worksheet>`,
      "xl/worksheets/_rels/sheet1.xml.rels": relationship("../drawings/drawing1.xml", "drawing"),
      "xl/drawings/drawing1.xml": `<xdr:wsDr><xdr:oneCellAnchor>
        <xdr:from><xdr:col>0</xdr:col><xdr:row>0</xdr:row></xdr:from>
        <xdr:ext cx="914400" cy="914400"/>
        <xdr:pic><xdr:blipFill><a:blip r:embed="rId1"/></xdr:blipFill></xdr:pic>
        </xdr:oneCellAnchor></xdr:wsDr>`,
      "xl/drawings/_rels/drawing1.xml.rels": relationship("../media/image.svg", "image"),
      "xl/media/image.svg": svg,
    },
  }[format];
  const encoder = new TextEncoder();
  const bytes = buildStoredZip(
    Object.entries(files).map(([name, content]) => ({ name, data: encoder.encode(content) })),
  );
  return { bytes, fileName: `${color}.${format}`, mimeType: "application/zip" };
}

function makeCanvas() {
  const painted = vi.fn();
  const drawImage = vi.fn();
  const ctx = {
    drawImage,
    fillRect: painted,
    fillText: painted,
    strokeRect: painted,
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    rotate: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
  };
  const canvas = { style: {}, getContext: () => ctx } as unknown as HTMLCanvasElement;
  return { canvas, drawImage, painted };
}

function delayedDecoder() {
  const first = { width: 8, height: 8, close: vi.fn() };
  const second = { width: 8, height: 8, close: vi.fn() };
  let finish!: () => void;
  let fail!: () => void;
  const pending = new Promise<typeof first>((resolve, reject) => {
    finish = () => resolve(first);
    fail = () => reject(new Error("Delayed image decode failed"));
  });
  const decode = vi.fn(async () => second).mockImplementationOnce(() => pending);
  vi.stubGlobal("createImageBitmap", decode);
  return { first, second, finish, fail, decode };
}

afterEach(() => vi.unstubAllGlobals());

for (const format of ["docx", "xlsx", "pptx"] as const) {
  describe(`${format} bitmap lifecycle`, () => {
    async function pendingRender() {
      const adapter = new adapters[format]();
      const decoder = delayedDecoder();
      const { canvas, painted, drawImage } = makeCanvas();
      await adapter.load(source(format, "red"), {});
      const render = () => adapter.renderPage(0, canvas, { scale: 1 });
      const pending = render();
      expect(decoder.decode).toHaveBeenCalledTimes(1);
      return { adapter, render, pending, painted, drawImage, ...decoder };
    }

    for (const outcome of ["success", "failure"] as const) {
      it(`ignores a previous document's late decode ${outcome} on the same canvas`, async () => {
        const run = await pendingRender();
        await run.adapter.load(source(format, "blue"), {});
        await run.render();
        expect(run.drawImage.mock.calls[0]?.[0]).toBe(run.second);
        run.painted.mockClear();
        run.drawImage.mockClear();
        if (outcome === "success") run.finish();
        else run.fail();
        await run.pending;
        expect(run.first.close).toHaveBeenCalledTimes(outcome === "success" ? 1 : 0);
        expect(run.painted).not.toHaveBeenCalled();
        expect(run.drawImage).not.toHaveBeenCalled();
        await run.render();
        expect(run.decode).toHaveBeenCalledTimes(2);
        expect(run.drawImage.mock.calls[0]?.[0]).toBe(run.second);
        expect(run.second.close).not.toHaveBeenCalled();
        run.adapter.dispose();
        expect(run.second.close).toHaveBeenCalledTimes(1);
      });
    }

    it("closes a bitmap decoded after disposal without drawing it or a placeholder", async () => {
      const run = await pendingRender();
      run.adapter.dispose();
      run.painted.mockClear();
      run.finish();
      await run.pending;
      expect(run.drawImage).not.toHaveBeenCalled();
      expect(run.painted).not.toHaveBeenCalled();
      expect(run.first.close).toHaveBeenCalledTimes(1);
      run.adapter.dispose();
      expect(run.first.close).toHaveBeenCalledTimes(1);
    });

    it("closes duplicate concurrent decodes without evicting the cached bitmap", async () => {
      const run = await pendingRender();
      await run.render();
      run.finish();
      await run.pending;
      expect(run.first.close).toHaveBeenCalledTimes(1);
      expect(run.second.close).not.toHaveBeenCalled();
      expect(run.drawImage.mock.calls.map(([bitmap]) => bitmap)).toEqual([run.second, run.second]);
      run.adapter.dispose();
      expect(run.second.close).toHaveBeenCalledTimes(1);
    });

    it("preserves an active document's pending image if its replacement fails", async () => {
      const run = await pendingRender();
      await expect(
        run.adapter.load({ ...source(format, "blue"), bytes: new Uint8Array() }, {}),
      ).rejects.toThrow();
      run.finish();
      await run.pending;
      await run.render();
      expect(run.decode).toHaveBeenCalledTimes(1);
      expect(run.drawImage.mock.calls.map(([bitmap]) => bitmap)).toEqual([run.first, run.first]);
      expect(run.first.close).not.toHaveBeenCalled();
      run.adapter.dispose();
      expect(run.first.close).toHaveBeenCalledTimes(1);
    });
  });
}
