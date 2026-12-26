import { afterEach, describe, expect, it, vi } from "vitest";
import { finishLoad, guardLoad } from "../src/adapters/adapter-load.js";
import { DocxDocumentAdapter } from "../src/adapters/docx/docx-adapter.js";
import * as docx from "../src/adapters/docx/docx-renderer.js";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { OfficeDocumentAdapter } from "../src/adapters/office-adapter.js";
import * as zip from "../src/adapters/office-zip.js";
import { PptxDocumentAdapter } from "../src/adapters/pptx/pptx-adapter.js";
import * as pptx from "../src/adapters/pptx/pptx-renderer.js";
import { XlsxDocumentAdapter } from "../src/adapters/xlsx/xlsx-adapter.js";
import * as xlsx from "../src/adapters/xlsx/xlsx-renderer.js";
import { documentWarnings } from "../src/document-warnings.js";
import { VellumError } from "../src/errors.js";
import { WebFontLoader } from "../src/fonts/font-loader.js";
import { FontScope } from "../src/fonts/font-scope.js";
import type { LoadedDocumentSource } from "../src/types.js";
import * as worker from "../src/worker/office-worker-client.js";

const formats = ["docx", "xlsx", "pptx", "hwpx"] as const;
type Format = (typeof formats)[number];

function watchRelease(scope?: FontScope) {
  if (!scope) throw new Error("Missing document font scope");
  return vi.spyOn(scope, "release");
}

function adapterFor(format: Format, fonts: WebFontLoader) {
  switch (format) {
    case "docx":
      return new DocxDocumentAdapter(fonts);
    case "xlsx":
      return new XlsxDocumentAdapter(fonts);
    case "pptx":
      return new PptxDocumentAdapter(fonts);
    case "hwpx":
      return new OfficeDocumentAdapter();
  }
}

function source(format: Format, marker: string): LoadedDocumentSource {
  const entries = {
    docx: {
      "word/document.xml": `<w:document><w:body><w:p><w:r><w:t>${marker}</w:t></w:r></w:p></w:body></w:document>`,
    },
    xlsx: {
      "xl/workbook.xml":
        '<workbook><sheets><sheet name="Sheet" sheetId="1" r:id="r1"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels":
        '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${marker}</t></is></c></row></sheetData></worksheet>`,
    },
    pptx: {
      "ppt/presentation.xml":
        '<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>',
      "ppt/_rels/presentation.xml.rels":
        '<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/></Relationships>',
      "ppt/slides/slide1.xml": `<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${marker}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    },
    hwpx: {
      "Contents/section0.xml": `<hp:p><hp:t>${marker}</hp:t></hp:p>`,
      "Contents/section1.xml": "<hp:p><hp:t>Appendix</hp:t></hp:p>",
    },
  };
  const encoder = new TextEncoder();
  const bytes = buildStoredZip(
    Object.entries(entries[format]).map(([name, text]) => ({ name, data: encoder.encode(text) })),
  );
  return { fileName: `${marker}.${format}`, mimeType: "", bytes };
}

function holdResult() {
  let release!: () => void;
  let ready!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const hold =
    <Args extends unknown[], T>(operation: (...args: Args) => Promise<T>) =>
    async (...args: Args) => {
      const result = await operation(...args);
      ready();
      await wait;
      return result;
    };
  return { hold, reached, release };
}

// Parse actual ZIP entries. Hold just the first result, with no timing assumptions.
function delayParse(format: Format) {
  const gate = holdResult();
  const { parseAndLayoutDocxOffThread, parsePptxOffThread, parseXlsxOffThread } = worker;
  const { readZipEntryText } = zip;
  switch (format) {
    case "docx":
      vi.spyOn(worker, "parseAndLayoutDocxOffThread").mockImplementationOnce(
        gate.hold(parseAndLayoutDocxOffThread),
      );
      break;
    case "xlsx":
      vi.spyOn(worker, "parseXlsxOffThread").mockImplementationOnce(gate.hold(parseXlsxOffThread));
      break;
    case "pptx":
      vi.spyOn(worker, "parsePptxOffThread").mockImplementationOnce(gate.hold(parsePptxOffThread));
      break;
    case "hwpx":
      vi.spyOn(zip, "readZipEntryText").mockImplementationOnce(gate.hold(readZipEntryText));
      break;
  }
  return gate;
}

afterEach(() => vi.restoreAllMocks());

const stale = { name: "VellumError", code: "DOCUMENT_OPEN_FAILED" };

describe.each(formats)("%s load order (#1287)", (format) => {
  it("rejects a late parse before starting more work and preserves the newest pages", async () => {
    const fonts = new WebFontLoader();
    const loadFonts = vi.spyOn(fonts, "loadFontsForDocument").mockResolvedValue({
      familyMap: new Map(),
      loadedAssets: [],
    });
    const adapter = adapterFor(format, fonts);
    await adapter.load(source(format, "Active"), {});
    const gate = delayParse(format);
    const older = adapter.load(source(format, "Older"), { customFontUrl: "/fonts" });
    await Promise.race([gate.reached, older]);
    expect((await adapter.getPageText(0)).fullText).toContain("Active");
    await adapter.load(source(format, "Newer"), {});
    gate.release();
    await expect(older).rejects.toMatchObject(stale);
    expect(loadFonts).not.toHaveBeenCalled();
    if (format === "hwpx") expect(zip.readZipEntryText).toHaveBeenCalledTimes(3);
    expect((await adapter.getPageText(0)).fullText).toContain("Newer");
    expect((await adapter.search("Older")).matches).toHaveLength(0);
    expect((await adapter.search("Newer")).matches).toHaveLength(1);
  });

  it("does not resurrect a disposed document and accepts a fresh load", async () => {
    const adapter = adapterFor(format, new WebFontLoader());
    const gate = delayParse(format);
    const older = adapter.load(source(format, "Older"), {});
    await Promise.race([gate.reached, older]);
    adapter.dispose();
    gate.release();
    await expect(older).rejects.toMatchObject(stale);
    await expect(adapter.getPageText(0)).rejects.toMatchObject({ code: "INVALID_PAGE_INDEX" });
    await adapter.load(source(format, "Next"), {});
    expect((await adapter.getPageText(0)).fullText).toContain("Next");
  });

  it("keeps the active document when the newest request fails before the older one finishes", async () => {
    const adapter = adapterFor(format, new WebFontLoader());
    const active = source(format, "Active");
    await adapter.load(active, {});
    const gate = delayParse(format);
    const older = adapter.load(source(format, "Older"), {});
    await Promise.race([gate.reached, older]);
    await expect(adapter.load({ ...active, bytes: new Uint8Array() }, {})).rejects.toBeInstanceOf(
      VellumError,
    );
    gate.release();
    await expect(older).rejects.toMatchObject(stale);
    expect((await adapter.getPageText(0)).fullText).toContain("Active");
  });

  it("honors the engine guard even without a second call to this adapter", async () => {
    const adapter = adapterFor(format, new WebFontLoader());
    await adapter.load(source(format, "Active"), {});
    const gate = delayParse(format);
    let current = true;
    const older = adapter.load(
      source(format, "Older"),
      guardLoad({}, () => current),
    );
    await Promise.race([gate.reached, older]);
    current = false;
    gate.release();
    await expect(older).rejects.toMatchObject(stale);
    expect((await adapter.getPageText(0)).fullText).toContain("Active");
  });
});

describe.each(["docx", "xlsx", "pptx"] as const)("%s font loading (#1287)", (format) => {
  it("passes a digest snapshot, exposes only known font warnings and resets on retry (#1146)", async () => {
    const fonts = new WebFontLoader();
    const failed = documentWarnings.fontIntegrity;
    const fallback = documentWarnings.fontIntegrityFallback;
    const load = vi
      .spyOn(fonts, "loadFontsForDocument")
      .mockResolvedValueOnce({
        familyMap: new Map(),
        loadedAssets: [],
        warnings: [failed, "Loader detail", failed, fallback],
      })
      .mockResolvedValue({ familyMap: new Map(), loadedAssets: [] });
    const adapter = adapterFor(format, fonts);
    const input = source(format, "Sample");
    const digest = "a".repeat(64);
    const fontIntegrity = { "sample.ttf": digest };
    const loading = adapter.load(input, { customFontUrl: "/fonts", fontIntegrity });
    fontIntegrity["sample.ttf"] = "b".repeat(64);
    const info = await loading;
    expect(load).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      "/fonts",
      {
        "sample.ttf": digest,
      },
      expect.any(FontScope),
    );
    expect(info.warnings).toEqual([failed, fallback]);
    const retry = await adapter.load(input, { customFontUrl: "/fonts" });
    expect(load.mock.calls[1]).toEqual([
      expect.anything(),
      "/fonts",
      undefined,
      expect.any(FontScope),
    ]);
    expect(retry.warnings).toBeUndefined();
    expect(info.warnings).toEqual([failed, fallback]);
    adapter.dispose();
  });

  it("retains the active scope through discard and releases it at the next commit (#1250)", async () => {
    const fonts = new WebFontLoader();
    const load = vi.spyOn(fonts, "loadFontsForDocument").mockResolvedValue({
      familyMap: new Map(),
      loadedAssets: [],
    });
    const adapter = adapterFor(format, fonts);
    const options = { customFontUrl: "/fonts" };
    await adapter.load(source(format, "Active"), options);
    const active = watchRelease(load.mock.calls[0][3]);
    const dropped = guardLoad({ ...options }, () => true);
    await adapter.load(source(format, "Discard"), dropped);
    const discarded = watchRelease(load.mock.calls[1][3]);
    expect(active).not.toHaveBeenCalled();
    finishLoad(dropped, false);
    expect(discarded).toHaveBeenCalledOnce();
    expect(active).not.toHaveBeenCalled();
    const replacement = guardLoad({ ...options }, () => true);
    await adapter.load(source(format, "Next"), replacement);
    const next = watchRelease(load.mock.calls[2][3]);
    expect(active).not.toHaveBeenCalled();
    finishLoad(replacement, true);
    expect(active).toHaveBeenCalledOnce();
    expect(next).not.toHaveBeenCalled();
    await adapter.load(source(format, "NoFonts"), {});
    expect(next).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledTimes(3);
    adapter.dispose();
  });

  it("releases both the active and pending scope immediately on disposal (#1250)", async () => {
    const fonts = new WebFontLoader();
    const result = { familyMap: new Map(), loadedAssets: [] };
    const gate = holdResult();
    const load = vi
      .spyOn(fonts, "loadFontsForDocument")
      .mockResolvedValueOnce(result)
      .mockImplementationOnce(gate.hold(async () => result));
    const adapter = adapterFor(format, fonts);
    const options = { customFontUrl: "/fonts" };
    await adapter.load(source(format, "Active"), options);
    const older = adapter.load(source(format, "Waiting"), options);
    await Promise.race([gate.reached, older]);
    const active = watchRelease(load.mock.calls[0][3]);
    const waiting = watchRelease(load.mock.calls[1][3]);
    adapter.dispose();
    expect(active).toHaveBeenCalledOnce();
    expect(waiting).toHaveBeenCalledOnce();
    gate.release();
    await expect(older).rejects.toMatchObject(stale);
    adapter.dispose();
    expect(active).toHaveBeenCalledOnce();
    expect(waiting).toHaveBeenCalledOnce();
  });

  it("keeps the new font and body when an older font arrives late or a replacement fails", async () => {
    const fonts = new WebFontLoader();
    const gate = holdResult();
    const loadFonts = vi
      .spyOn(fonts, "loadFontsForDocument")
      .mockImplementationOnce(
        gate.hold(async () => ({
          familyMap: new Map([["sans-serif", "OlderFont"]]),
          loadedAssets: [],
        })),
      )
      .mockResolvedValueOnce({
        familyMap: new Map([["sans-serif", "NewerFont"]]),
        loadedAssets: [],
      });
    const adapter = adapterFor(format, fonts);
    const options = { customFontUrl: "/fonts" };
    const older = adapter.load(source(format, "Older"), options);
    await Promise.race([gate.reached, older]);
    const oldScope = watchRelease(loadFonts.mock.calls[0][3]);
    const replacement = adapter.load(source(format, "Newer"), options);
    expect(oldScope).toHaveBeenCalledOnce();
    await replacement;
    const active = watchRelease(loadFonts.mock.calls[1][3]);
    gate.release();
    await expect(older).rejects.toMatchObject(stale);
    expect(oldScope).toHaveBeenCalledOnce();
    const failure = new VellumError("DOCUMENT_OPEN_FAILED", "Failed font load");
    const release = vi.spyOn(FontScope.prototype, "release");
    loadFonts.mockRejectedValueOnce(failure);
    await expect(adapter.load(source(format, "Failed"), options)).rejects.toBe(failure);
    expect(release).toHaveBeenCalledOnce();
    expect(release.mock.contexts[0]).toBe(loadFonts.mock.calls[2][3]);
    expect(active).not.toHaveBeenCalled();
    expect((await adapter.getPageText(0)).fullText).toContain("Newer");

    const drawDoc = vi.spyOn(docx, "renderDocxPageToCanvas").mockResolvedValue(undefined);
    const drawSheet = vi.spyOn(xlsx, "renderXlsxSheetToCanvas").mockResolvedValue(undefined);
    const drawSlide = vi.spyOn(pptx, "renderPptxSlideToCanvas").mockResolvedValue(undefined);
    await adapter.renderPage(0, {} as HTMLCanvasElement, { scale: 1 });
    if (format === "docx") {
      expect(drawDoc.mock.calls[0]?.[6]?.familyMap?.get("sans-serif")).toBe("NewerFont");
    } else if (format === "xlsx") {
      expect(drawSheet.mock.calls[0]?.[4]).toBe("NewerFont");
    } else {
      expect(drawSlide.mock.calls[0]?.[5]).toBe("NewerFont");
    }
    adapter.dispose();
    expect(active).toHaveBeenCalledOnce();
  });
});
