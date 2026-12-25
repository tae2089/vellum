import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { afNumberFormat, afSimpleCalculate } from "../src/acroform-js.js";
import {
  extractDocxParagraphTexts,
  repackageDocxZip,
} from "../src/adapters/docx/docx-serializer.js";
import { parseEmailBytes } from "../src/adapters/email-parser.js";
import { listZipEntries, readZipEntryText } from "../src/adapters/office-zip.js";
import { VellumEngine } from "../src/engine.js";
import type { DocumentAdapter, DocumentInfo } from "../src/types.js";

function createDeferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeDocInfo(title: string, pageCount: number): DocumentInfo {
  return {
    title,
    mimeType: "application/pdf",
    pageCount,
    pages: Array.from({ length: pageCount }, (_, i) => ({
      pageIndex: i,
      width: 600,
      height: 800,
      rotation: 0 as const,
    })),
    outline: [],
  };
}

function makeAdapter(id: string, overrides: Partial<DocumentAdapter>): DocumentAdapter {
  return {
    id,
    canHandle: () => true,
    load: vi.fn(async () => makeDocInfo(id, 3)),
    renderPage: vi.fn(async () => {}),
    getPageText: vi.fn(async () => ({ pageIndex: 0, width: 600, height: 800, items: [] })),
    search: vi.fn(async () => ({ query: "", matches: [] })),
    dispose: vi.fn(),
    ...overrides,
  } as unknown as DocumentAdapter;
}

describe("Batch 7b regressions (#458, #459, #462, #463, #464)", () => {
  it("#458 discards stale search results in redactSearchMatches after document switch", async () => {
    const searchDeferred = createDeferred<{
      query: string;
      matches: Array<{
        pageIndex: number;
        text: string;
        matchStart: number;
        matchEnd: number;
        rects: Array<{ left: number; top: number; width: number; height: number }>;
      }>;
    }>();
    const applyA = vi.fn(async () => ({ pagesModified: 1, removedObjects: 1, appliedRegions: 1 }));
    const applyB = vi.fn(async () => ({ pagesModified: 1, removedObjects: 1, appliedRegions: 1 }));

    const adapterA = makeAdapter("A", {
      canHandle: (_m, _f, bytes) => bytes?.[0] === 1,
      search: vi.fn(() => searchDeferred.promise) as unknown as DocumentAdapter["search"],
      applyRedactions: applyA,
    });
    const adapterB = makeAdapter("B", {
      canHandle: (_m, _f, bytes) => bytes?.[0] === 4,
      load: vi.fn(async () => makeDocInfo("B", 2)),
      applyRedactions: applyB,
    });

    const engine = new VellumEngine({ adapters: [adapterA, adapterB] });

    await engine.load(new Uint8Array([1, 2, 3]), { fileName: "a.pdf" });
    const redactPromise = engine.redactSearchMatches("query");

    await engine.load(new Uint8Array([4, 5, 6]), { fileName: "b.pdf" });
    searchDeferred.resolve({
      query: "query",
      matches: [
        {
          pageIndex: 0,
          text: "query",
          matchStart: 0,
          matchEnd: 5,
          rects: [{ left: 0.1, top: 0.1, width: 0.2, height: 0.05 }],
        },
      ],
    });

    await expect(redactPromise).rejects.toThrowError(/active document changed/);
    expect(applyA).not.toHaveBeenCalled();
    expect(applyB).not.toHaveBeenCalled();
  });

  it("#459 discards stale deletePage/movePage/rotatePage responses after document switch", async () => {
    const delDeferred = createDeferred<DocumentInfo>();
    const moveDeferred = createDeferred<DocumentInfo>();
    const rotDeferred = createDeferred<DocumentInfo>();

    const adapterA = makeAdapter("A", {
      canHandle: (_m, _f, bytes) => bytes?.[0] === 1,
      deletePage: vi.fn(() => delDeferred.promise),
      movePage: vi.fn(() => moveDeferred.promise),
      rotatePage: vi.fn(() => rotDeferred.promise),
    });
    const adapterB = makeAdapter("B", {
      canHandle: (_m, _f, bytes) => bytes?.[0] === 2,
      load: vi.fn(async () => makeDocInfo("B", 5)),
    });

    const engine = new VellumEngine({ adapters: [adapterA, adapterB] });

    await engine.load(new Uint8Array([1]), { fileName: "a.pdf" });
    const pDel = engine.deletePage(0);
    const pMove = engine.movePage(0, 1);
    const pRot = engine.rotatePage(0, 90);

    await engine.load(new Uint8Array([2]), { fileName: "b.pdf" });

    delDeferred.resolve(makeDocInfo("A", 2));
    moveDeferred.resolve(makeDocInfo("A", 3));
    rotDeferred.resolve(makeDocInfo("A", 3));

    await expect(pDel).rejects.toThrowError(/active document changed/);
    await expect(pMove).rejects.toThrowError(/active document changed/);
    await expect(pRot).rejects.toThrowError(/active document changed/);
    expect(engine.getState().document?.title).toBe("B");
    expect(engine.getState().document?.pageCount).toBe(5);
  });

  it("#462 preserves hyperlink, drawing, and break XML on DOCX align-only edit", async () => {
    const fixture = new Uint8Array(
      fs.readFileSync(path.resolve(process.cwd(), "tests/fixtures/rich-korean-sample.docx")),
    );
    const readDocXml = async (zipBytes: Uint8Array) => {
      const entry = listZipEntries(zipBytes).find((e) => e.name === "word/document.xml");
      if (!entry) throw new Error("missing word/document.xml");
      return readZipEntryText(zipBytes, entry);
    };
    const texts = extractDocxParagraphTexts(await readDocXml(fixture));
    const countTag = async (zipBytes: Uint8Array, tag: string) => {
      const xml = await readDocXml(zipBytes);
      return (xml.match(new RegExp(`<${tag}\\b`, "g")) ?? []).length;
    };

    const origHyperlink = await countTag(fixture, "w:hyperlink");
    const origDrawing = await countTag(fixture, "w:drawing");
    const origBr = await countTag(fixture, "w:br");

    const edits = [1, 17, 18].map((index) => ({
      index,
      text: texts[index] ?? "",
      align: "right" as const,
    }));
    const saved = await repackageDocxZip(fixture, edits);
    expect(await countTag(saved, "w:hyperlink")).toBe(origHyperlink);
    expect(await countTag(saved, "w:drawing")).toBe(origDrawing);
    expect(await countTag(saved, "w:br")).toBe(origBr);
    const savedXml = await readDocXml(saved);
    expect(savedXml).toContain('<w:jc w:val="right"/>');
  });

  it("#463 decodes raw UTF-8 Korean headers and 8bit body identically to base64 EML", () => {
    const sample = "한글 테스트 서울";
    const eml8bit = new TextEncoder().encode(
      [
        `Subject: ${sample}`,
        "From: sender@example.com",
        "Content-Type: text/plain; charset=UTF-8",
        "Content-Transfer-Encoding: 8bit",
        "",
        sample,
      ].join("\r\n"),
    );
    const b64Body = Buffer.from(sample, "utf-8").toString("base64");
    const emlBase64 = new TextEncoder().encode(
      [
        `Subject: ${sample}`,
        "From: sender@example.com",
        "Content-Type: text/plain; charset=UTF-8",
        "Content-Transfer-Encoding: base64",
        "",
        b64Body,
      ].join("\r\n"),
    );

    const parsed8 = parseEmailBytes(eml8bit);
    const parsedB64 = parseEmailBytes(emlBase64);
    expect(parsed8.subject).toBe(sample);
    expect(parsed8.bodyText).toBe(sample);
    expect(parsedB64.subject).toBe(sample);
    expect(parsedB64.bodyText).toBe(sample);
  });

  it("#464 round-trips all 4 AFNumber_Format sepStyles back into afSimpleCalculate", () => {
    for (const sepStyle of [0, 1, 2, 3]) {
      const formatted = afNumberFormat(1234.5, 2, sepStyle);
      expect(afSimpleCalculate("SUM", ["a"], { a: formatted })).toBeCloseTo(1234.5, 6);
    }
    expect(() => afSimpleCalculate("SUM", ["a"], { a: "1,23.45" })).toThrowError();
  });
});
