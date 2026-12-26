import { afterEach, describe, expect, it, vi } from "vitest";
import { DocxDocumentAdapter } from "../src/adapters/docx/docx-adapter.js";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { LazyDocumentAdapter } from "../src/adapters/lazy-adapter.js";
import { OfficeDocumentAdapter } from "../src/adapters/office-adapter.js";
import { PptxDocumentAdapter } from "../src/adapters/pptx/pptx-adapter.js";
import { XlsxDocumentAdapter } from "../src/adapters/xlsx/xlsx-adapter.js";
import { createDefaultAdapters } from "../src/default-adapters.js";
import { VellumEngine } from "../src/engine.js";
import * as regexSession from "../src/regex-session.js";
import type { DocumentAdapter } from "../src/types.js";

function policy(allow: boolean) {
  return {
    createScriptURL: vi.fn((url: string) => {
      if (!allow) throw new Error("Not approved");
      return url;
    }),
  };
}

function requestedPaths(host: ReturnType<typeof policy>) {
  return host.createScriptURL.mock.calls.map(([url]) =>
    new URL(url).pathname.split("/src/").at(-1),
  );
}

const denied = { code: "WASM_LOAD_FAILED" };
const source = {
  fileName: "sample.eml",
  mimeType: "message/rfc822",
  bytes: new TextEncoder().encode("Subject: Sample\r\n\r\nHello"),
};

const word = {
  "word/document.xml":
    "<w:document><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p></w:body></w:document>",
};
const sheet = {
  "xl/workbook.xml":
    '<workbook><sheets><sheet name="Sheet" sheetId="1" r:id="r1"/></sheets></workbook>',
  "xl/_rels/workbook.xml.rels":
    '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
  "xl/worksheets/sheet1.xml":
    '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Hello</t></is></c></row></sheetData></worksheet>',
};
const slides = {
  "ppt/presentation.xml":
    '<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>',
  "ppt/_rels/presentation.xml.rels":
    '<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/></Relationships>',
  "ppt/slides/slide1.xml":
    "<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Hello</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>",
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Main-thread lazy module approval (#1165)", () => {
  it.each([
    ["hwp-wasm", "hwp-adapter.js"],
    ["docx-rich", "docx/docx-adapter.js"],
    ["xlsx-office", "xlsx/xlsx-adapter.js"],
    ["pptx-office", "pptx/pptx-adapter.js"],
    ["office-wasm", "office-adapter.js"],
    ["email", "email-adapter.js"],
    ["tiff", "tiff-adapter.js"],
  ])("checks the fixed %s module before creating the adapter", async (id, path) => {
    const trustedTypesPolicy = policy(false);
    const adapter = createDefaultAdapters().find((item) => item.id === id);
    if (!(adapter instanceof LazyDocumentAdapter)) throw new Error("Missing lazy adapter");
    await expect(adapter.load(source, { trustedTypesPolicy })).rejects.toMatchObject(denied);
    expect(requestedPaths(trustedTypesPolicy)).toEqual([`adapters/${path}`]);
    expect(adapter.getLoadedAdapter()).toBeNull();
  });

  it("keeps approvals local to each engine and permits retry after denial", async () => {
    const first = policy(false);
    const second = policy(true);
    const a = new VellumEngine({ trustedTypesPolicy: first });
    const b = new VellumEngine({ trustedTypesPolicy: second });
    expect(a.trustedTypesPolicy).toBe(first);
    expect(b.trustedTypesPolicy).toBe(second);
    const file = new File([source.bytes], source.fileName, { type: source.mimeType });
    await Promise.all([
      expect(a.load(file)).rejects.toMatchObject(denied),
      expect(b.load(file)).resolves.toMatchObject({ pageCount: 1 }),
    ]);
    first.createScriptURL.mockImplementationOnce((url) => url);
    await expect(a.load(file)).resolves.toMatchObject({ pageCount: 1 });
    const path = "adapters/email-adapter.js";
    expect(requestedPaths(first)).toEqual([path, path]);
    expect(requestedPaths(second)).toEqual([path]);
    a.dispose();
    b.dispose();
  });

  it.each([false, true])("guards PDF fallback modules before saving (lazy=%s)", async (lazy) => {
    const trustedTypesPolicy = policy(false);
    const saveDocument = vi.fn(async () => new Uint8Array([1]));
    const adapter: DocumentAdapter = {
      id: "sample",
      canHandle: () => true,
      load: async () => ({
        title: "Sample",
        mimeType: "application/pdf",
        pageCount: 1,
        pages: [{ pageIndex: 0, width: 10, height: 10, rotation: 0 }],
        outline: [],
      }),
      renderPage: async () => {},
      saveDocument,
      dispose: () => {},
    };
    const wrapper = new LazyDocumentAdapter({
      id: "lazy",
      match: () => true,
      loadAdapter: async () => adapter,
    });
    const engine = new VellumEngine({ adapters: [lazy ? wrapper : adapter], trustedTypesPolicy });
    await engine.load(source.bytes);
    await expect(engine.validateCompliance()).rejects.toMatchObject(denied);
    await expect(engine.optimizeDocument()).rejects.toMatchObject(denied);
    await expect(engine.convertToPdfA2b()).rejects.toMatchObject(denied);
    await expect(engine.signDocument({ externalSigner: vi.fn() })).rejects.toMatchObject(denied);
    expect(requestedPaths(trustedTypesPolicy)).toEqual([
      "compliance.js",
      "pdf-optimizer.js",
      "pdfa-converter.js",
      "pdf-signing.js",
    ]);
    expect(saveDocument).not.toHaveBeenCalled();
    engine.dispose();
  });

  it.each([
    ["Office XML", OfficeDocumentAdapter, word, "sample.docx"],
    ["DOCX", DocxDocumentAdapter, word, "sample.docx"],
    ["XLSX", XlsxDocumentAdapter, sheet, "sample.xlsx"],
    ["PPTX", PptxDocumentAdapter, slides, "sample.pptx"],
  ] as const)(
    "uses the committed %s policy only for regex imports and sessions",
    async (_, Adapter, entries, fileName) => {
      const adapter = new Adapter();
      const first = policy(false);
      const second = policy(true);
      const doc = {
        bytes: buildStoredZip(
          Object.entries(entries).map(([name, text]) => ({
            name,
            data: new TextEncoder().encode(text),
          })),
        ),
        fileName,
        mimeType: "",
      };
      const result = { query: "Hello", matches: [] };
      const session = vi.spyOn(regexSession, "withRegexSession").mockResolvedValue(result);
      await adapter.load(doc, { trustedTypesPolicy: first });
      await expect(adapter.search("Hello")).resolves.toMatchObject({ query: "Hello" });
      expect(first.createScriptURL).not.toHaveBeenCalled();
      await expect(adapter.load(source, { trustedTypesPolicy: second })).rejects.toThrow();
      await expect(adapter.search("Hello", { regex: true })).rejects.toMatchObject(denied);
      expect(requestedPaths(first)).toEqual(["regex-session.js"]);
      expect(session).not.toHaveBeenCalled();
      await adapter.load(doc, { trustedTypesPolicy: second });
      await expect(adapter.search("Hello", { regex: true })).resolves.toEqual(result);
      expect(requestedPaths(second)).toEqual(["regex-session.js"]);
      expect(session).toHaveBeenCalledWith(expect.any(RegExp), expect.any(Function), second);
      adapter.dispose();
    },
  );
});
