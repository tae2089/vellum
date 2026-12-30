import type { DocumentInfo, PageTextContent, VellumEngine, ViewerState } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { collectDocumentText } from "../src/controllers/document-text.js";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function page(pageIndex: number, ...lines: string[]): PageTextContent {
  return {
    pageIndex,
    pageWidth: 600,
    pageHeight: 800,
    fullText: lines.join(" "),
    spans: lines.map((text, i) => ({
      text,
      fontSize: 12,
      charStart: 0,
      charEnd: text.length,
      rect: { left: 0, top: 0.1 * i, width: 0.5, height: 0.05 },
    })),
  };
}

function fixture(pageCount = 3, mimeType = "text/plain") {
  const document: DocumentInfo = {
    title: "fixture",
    mimeType,
    pages: Array.from({ length: pageCount }, (_, pageIndex) => ({
      pageIndex,
      width: 600,
      height: 800,
      rotation: 0,
    })),
    pageCount,
    outline: [],
  };
  let state = { document, loaded: true, loading: false } as ViewerState;
  const listeners = new Set<(state: ViewerState) => void>();
  const getPageText = vi.fn<VellumEngine["getPageText"]>();
  const renderPage = vi.fn<VellumEngine["renderPage"]>();
  const engine: Pick<VellumEngine, "getState" | "subscribe" | "getPageText" | "renderPage"> = {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      listener(state);
      return () => listeners.delete(listener);
    },
    getPageText,
    renderPage,
  };
  function update(patch: Partial<ViewerState>) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener(state);
  }
  const control = new AbortController();
  const cached = new Map<number, PageTextContent>();
  const collect = () => collectDocumentText(engine as VellumEngine, cached, control.signal);
  return { collect, cached, control, listeners, update, getPageText, renderPage, document };
}

describe("collectDocumentText", () => {
  it("reads only uncached pages sequentially and preserves the full selection on large documents", async () => {
    const count = 123;
    const { cached, control, collect, getPageText, renderPage, listeners } = fixture(count);
    const lines = Array.from({ length: count }, (_, i) => ` ${i} ${"한".repeat(8192)} `);
    for (const i of [122, 64, 0]) cached.set(i, page(i, lines[i]));
    const snapshot = new Map(cached);
    let active = 0;
    getPageText.mockImplementation(async (i) => {
      expect(++active).toBe(1);
      await Promise.resolve();
      active--;
      return page(i, lines[i]);
    });

    expect(await collect()).toBe(lines.join("\n"));
    const missing = lines.map((_, i) => i).filter((i) => !snapshot.has(i));
    expect(getPageText.mock.calls).toEqual(missing.map((i) => [i, { signal: control.signal }]));
    expect(cached).toEqual(snapshot);
    expect(renderPage).not.toHaveBeenCalled();
    expect(listeners.size).toBe(0);
  });

  it("keeps line geometry, unpositioned text and existing line breaks across cached pages", async () => {
    const { collect, cached, getPageText } = fixture(4);
    cached.set(0, page(0, "한 줄", "둘째\r\n"));
    cached.set(1, page(1));
    cached.set(2, { ...page(2), fullText: " 셋째 " });
    cached.set(3, page(3, "넷째"));
    expect(await collect()).toBe("한 줄\n둘째\r\n 셋째 \n넷째");
    expect(getPageText).not.toHaveBeenCalled();
  });

  it("uses a shared column origin for paginated sheets and resets it on the next sheet", async () => {
    const { collect, cached, getPageText } = fixture(3, XLSX_MIME);
    const first = page(0, "D1");
    first.spans[0].cell = { sheetIndex: 0, row: 0, column: 3 };
    cached.set(0, first);
    const next = page(1, "B2", "D2");
    next.spans[0].cell = { sheetIndex: 0, row: 1, column: 1 };
    next.spans[1].cell = { sheetIndex: 0, row: 1, column: 3 };
    const last = page(2, "다음");
    last.spans[0].cell = { sheetIndex: 1, row: 0, column: 7 };
    getPageText.mockResolvedValueOnce(next).mockResolvedValueOnce(last);
    expect(await collect()).toBe("\t\tD1\nB2\t\tD2\n다음");
  });

  it("keeps A1 and C801 aligned across a blank XLSX page without copying the sheet name", async () => {
    const { collect, cached, getPageText } = fixture(3, XLSX_MIME);
    const first = page(0, "A1");
    first.spans[0].cell = { sheetIndex: 0, row: 0, column: 0 };
    const last = page(2, "C801");
    last.spans[0].cell = { sheetIndex: 0, row: 800, column: 2 };
    cached.set(0, first);
    cached.set(2, last);
    getPageText.mockResolvedValueOnce({ ...page(1), fullText: "시트 이름" });
    expect(await collect()).toBe("A1\n\t\tC801");
  });

  it("returns no text for a workbook with only empty sheets", async () => {
    const { cached, collect } = fixture(2, XLSX_MIME);
    cached.set(0, { ...page(0), fullText: "첫 시트" });
    cached.set(1, { ...page(1), fullText: "둘째 시트" });
    expect(await collect()).toBe("");
  });

  it.each(["aborted", "unloaded", "loading", "missing"])(
    "does not start reading an unavailable document (%s)",
    async (reason) => {
      const { control, update, collect, getPageText, listeners } = fixture();
      if (reason === "aborted") control.abort("cancelled");
      if (reason === "unloaded") update({ loaded: false });
      if (reason === "loading") update({ loading: true });
      if (reason === "missing") update({ document: null });
      await expect(collect()).rejects.toMatchObject({ name: "AbortError" });
      expect(getPageText).not.toHaveBeenCalled();
      expect(listeners.size).toBe(0);
    },
  );

  it.each(["abort", "replace", "clear", "loading"])(
    "rejects immediately while an adapter ignores cancellation (%s)",
    async (reason) => {
      const { cached, control, document, collect, getPageText, update, listeners } = fixture();
      cached.set(0, page(0, "첫 쪽"));
      let release!: (page: PageTextContent) => void;
      getPageText.mockReturnValueOnce(
        new Promise((resolve) => {
          release = resolve;
        }),
      );
      const remove = vi.spyOn(control.signal, "removeEventListener");
      const pending = collect();
      expect(getPageText).toHaveBeenCalledWith(1, { signal: control.signal });
      if (reason === "abort") control.abort(new Error("cancelled"));
      if (reason === "replace") update({ document: { ...document } });
      if (reason === "clear") update({ loaded: false, document: null });
      if (reason === "loading") {
        update({ loading: true });
        update({ loading: false });
      }
      await expect(pending).rejects.toBeInstanceOf(DOMException);
      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
      release(page(1, "늦은 결과"));
      await Promise.resolve();
      expect(getPageText).toHaveBeenCalledOnce();
      expect(cached.size).toBe(1);
      expect(listeners.size).toBe(0);
      expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    },
  );

  it("discards a resolved page when the document is replaced before the next microtask", async () => {
    const { document, collect, getPageText, update } = fixture(1);
    getPageText.mockResolvedValue(page(0, "첫 쪽"));
    const pending = collect();
    update({ document: { ...document } });
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("rejects extraction errors without returning partial text or requesting later pages", async () => {
    const { collect, getPageText, listeners, cached } = fixture();
    const error = new Error("Extraction failed");
    getPageText.mockResolvedValueOnce(page(0, "첫 쪽")).mockRejectedValueOnce(error);
    await expect(collect()).rejects.toBe(error);
    expect(getPageText).toHaveBeenCalledTimes(2);
    expect(cached.size).toBe(0);
    expect(listeners.size).toBe(0);
  });
});
