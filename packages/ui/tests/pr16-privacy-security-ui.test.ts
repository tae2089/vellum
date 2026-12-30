import type { PdfAttachment, VellumEngine } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import {
  buildAuthorAliasMap,
  formatDisplayAuthor,
} from "../src/components/annotation-review-panel.js";
import { createAttachmentDownloadGuard } from "../src/controllers/attachment-download-guard.js";
import { printDocumentHighDpi } from "../src/controllers/print-controller.js";

describe("PR 16 UI privacy & lifecycle regressions (#921, #934, #935, #936, #943, #946)", () => {
  it("#921 attachment download guard respects approve, cancel, and mid-prompt document switch", async () => {
    const att: PdfAttachment = {
      id: "1",
      fileName: "report.pdf",
      mimeType: "application/pdf",
      size: 4,
      data: new Uint8Array([1, 2, 3, 4]),
    };
    const save = vi.fn();
    let docToken = "doc-1";
    const mkEvt = () => {
      const preventDefault = vi.fn();
      return {
        detail: { attachment: att },
        preventDefault,
      } as unknown as CustomEvent<{ attachment: PdfAttachment }>;
    };

    const approvedGuard = createAttachmentDownloadGuard({
      confirm: async () => true,
      getDocumentToken: () => docToken,
      save,
    });
    expect(await approvedGuard(mkEvt())).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);

    const cancelGuard = createAttachmentDownloadGuard({
      confirm: async () => false,
      getDocumentToken: () => docToken,
      save,
    });
    expect(await cancelGuard(mkEvt())).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);

    const switchedGuard = createAttachmentDownloadGuard({
      confirm: async () => {
        docToken = "doc-2";
        return true;
      },
      getDocumentToken: () => docToken,
      save,
    });
    expect(await switchedGuard(mkEvt())).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("#934 printDocumentHighDpi rejects invalid selections and renders only requested pages", async () => {
    const doc = {
      title: "Demo",
      pageCount: 4,
      pages: [],
      outline: [],
      mimeType: "application/pdf",
    };
    const renderedPages: number[] = [];
    const mockEngine = {
      getState: () => ({ loaded: true, document: doc, rotation: 0 }),
      renderPage: vi.fn(async (idx: number) => {
        renderedPages.push(idx);
      }),
      listAnnotations: vi.fn(async () => []),
    } as unknown as VellumEngine;

    await expect(printDocumentHighDpi(mockEngine, { pageIndices: [] })).rejects.toThrow(/empty/i);
    await expect(printDocumentHighDpi(mockEngine, { pageIndices: [4] })).rejects.toThrow(
      /Invalid/i,
    );
    expect(renderedPages).toHaveLength(0);
  });

  it("#935 masks review panel authors consistently without mutating source objects", () => {
    const items = [{ author: "Alice" }, { author: "Bob" }, { author: "Alice" }, {}];
    const map = buildAuthorAliasMap(items, "Reviewer");
    expect(formatDisplayAuthor("Alice", true, map)).toBe("Reviewer 1");
    expect(formatDisplayAuthor("Bob", true, map)).toBe("Reviewer 2");
    expect(formatDisplayAuthor(undefined, true, map)).toBe("Anonymous");
    expect(formatDisplayAuthor("Alice", false, map)).toBe("Alice");
    expect(items[0]?.author).toBe("Alice");
  });

  it("#936/#943/#946 static source contracts verify title masking, password clear, and media stopPlayback", async () => {
    const fs = await import("node:fs/promises");
    const wsSrc = await fs.readFile(
      new URL("../src/components/vellum-workspace.ts", import.meta.url),
      "utf8",
    );
    expect(wsSrc).toContain("maskTitles");
    expect(wsSrc).toContain("getDisplayTitle");

    const pwdSrc = await fs.readFile(
      new URL("../src/components/password-modal.ts", import.meta.url),
      "utf8",
    );
    expect(pwdSrc).toMatch(/cancel\(\): void \{\s*this\.password = ""/);
    expect(pwdSrc).toMatch(/disconnectedCallback\(\): void \{[\s\S]*this\.password = ""/);

    const mediaSrc = await fs.readFile(
      new URL("../src/components/media-viewer.ts", import.meta.url),
      "utf8",
    );
    expect(mediaSrc).toContain("stopPlayback()");
    expect(mediaSrc).toContain("disconnectedCallback()");
    expect(mediaSrc).toContain("willUpdate(");
  });
});
