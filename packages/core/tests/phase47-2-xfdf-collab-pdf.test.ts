import { describe, expect, it, vi } from "vitest";
import { PdfWasmDocumentAdapter } from "../src/adapters/pdf-wasm-adapter.js";
import { AnnotationCollabBridge, type AnnotationSyncEvent } from "../src/collaboration.js";
import { PresenceTracker } from "../src/collaboration-presence.js";
import { VellumError } from "../src/errors.js";
import { enMessages } from "../src/i18n-en.js";
import { koMessages } from "../src/i18n-ko.js";
import type { PageInfo } from "../src/types.js";
import { normalizeXfdfForPageSizes } from "../src/worker/annotation-store-xfdf-norm.js";
import { PdfWorkerClient } from "../src/worker/worker-client.js";

describe("Phase 47-2: XFDF, Collab, PDF adapter, and i18n fixes", () => {
  it("#1517 normalizes start, end, and callout attributes on rotated and CropBox pages", () => {
    const pages: PageInfo[] = [
      {
        pageIndex: 0,
        width: 600,
        height: 800,
        rotation: 90,
        cropBox: { x: 20, y: 30, width: 560, height: 740 },
      } as unknown as PageInfo,
    ];
    const xfdf =
      '<xfdf><annots><line page="0" name="l1" start="100,200" end="300,400" callout="120,220,180,260,240,300" /></annots></xfdf>';
    const out = normalizeXfdfForPageSizes(xfdf, pages);
    const start = /start="([^"]+)"/.exec(out)?.[1] ?? "";
    const end = /end="([^"]+)"/.exec(out)?.[1] ?? "";
    const callout = /callout="([^"]+)"/.exec(out)?.[1] ?? "";
    for (const val of [start, end, callout]) {
      const nums = val.split(",").map(Number);
      expect(nums.length).toBeGreaterThanOrEqual(2);
      for (const n of nums) {
        expect(Number.isFinite(n)).toBe(true);
        expect(n).toBeGreaterThanOrEqual(0);
        expect(n).toBeLessThanOrEqual(1);
      }
    }
  });

  it("#1340 ignores out-of-order stale presence updates regardless of arrival order", () => {
    const run = (order: "new-first" | "old-first") => {
      const tracker = new PresenceTracker();
      const base = { userId: "u", name: "Kim", color: "#fff" };
      const newer = { ...base, pageIndex: 3, lastSeenMs: 49_000 };
      const older = { ...base, pageIndex: 1, lastSeenMs: 10_000 };
      if (order === "new-first") {
        tracker.joinOrUpdate(newer, 50_000);
        tracker.joinOrUpdate(older, 50_000);
      } else {
        tracker.joinOrUpdate(older, 50_000);
        tracker.joinOrUpdate(newer, 50_000);
      }
      return {
        page: tracker.getUsers()[0]?.pageIndex,
        onPage3: tracker.getUserCountOnPage(3),
        pruned: tracker.pruneStale(50_000),
      };
    };
    const r1 = run("new-first");
    const r2 = run("old-first");
    expect(r1).toEqual({ page: 3, onPage3: 1, pruned: [] });
    expect(r2).toEqual(r1);
  });

  it("#1337 keeps newer import contents regardless of update/import arrival order", async () => {
    const run = async (events: AnnotationSyncEvent[]) => {
      const contentsById = new Map<string, string>();
      const target = {
        exportXfdf: async () => "<xfdf><annots></annots></xfdf>",
        importXfdf: async (xml: string) => {
          const matches = xml.matchAll(/<text\b[^>]*name="([^"]+)"[^>]*contents="([^"]+)"/g);
          let count = 0;
          for (const m of matches) {
            if (m[1] && m[2]) {
              contentsById.set(m[1], m[2]);
              count += 1;
            }
          }
          return count;
        },
      };
      const transport = {
        send: vi.fn(),
        onReceive: () => () => undefined,
      };
      const bridge = new AnnotationCollabBridge(target, transport, {
        author: "Kim",
        peerId: "peer-1",
      });
      for (const ev of events) {
        await bridge.applyRemote(ev);
      }
      bridge.dispose();
      return Object.fromEntries(contentsById);
    };

    const updateEv: AnnotationSyncEvent = {
      type: "update",
      annotationId: "x",
      author: "Kim",
      peerId: "peer-1",
      timestamp: "2026-12-26T00:00:03.000Z",
      xfdf: '<xfdf><annots><text name="x" contents="update" /></annots></xfdf>',
    };
    const importEv: AnnotationSyncEvent = {
      type: "import",
      author: "Kim",
      peerId: "peer-1",
      timestamp: "2026-12-26T00:00:04.000Z",
      xfdf: '<xfdf><annots><text name="x" contents="import" /></annots></xfdf>',
    };
    const unrelatedEv: AnnotationSyncEvent = {
      type: "update",
      annotationId: "y",
      author: "Kim",
      peerId: "peer-1",
      timestamp: "2026-12-26T00:00:02.000Z",
      xfdf: '<xfdf><annots><text name="y" contents="keep-y" /></annots></xfdf>',
    };

    const res1 = await run([updateEv, importEv, unrelatedEv]);
    const res2 = await run([importEv, updateEv, unrelatedEv]);
    expect(res1).toEqual({ x: "import", y: "keep-y" });
    expect(res2).toEqual({ x: "import", y: "keep-y" });
  });

  it("#1342 preserves loaded PDF state when opening a corrupted or cancelled password PDF fails", async ({
    onTestFinished,
  }) => {
    const adapter = new PdfWasmDocumentAdapter();
    const validInfo = {
      title: "good.pdf",
      outline: [],
      mimeType: "application/pdf",
      pageCount: 1,
      pages: [{ pageIndex: 0, width: 600, height: 800, rotation: 0 as const }],
    };
    const saved = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    onTestFinished(() => vi.restoreAllMocks());
    vi.spyOn(PdfWorkerClient.prototype, "init").mockResolvedValue("ready");
    const open = vi
      .spyOn(PdfWorkerClient.prototype, "open")
      .mockResolvedValueOnce(validInfo)
      .mockRejectedValueOnce(new VellumError("DOCUMENT_OPEN_FAILED", "Corrupted PDF"))
      .mockRejectedValueOnce(new VellumError("INVALID_PASSWORD", "Password required"));
    const save = vi.spyOn(PdfWorkerClient.prototype, "saveDocument").mockResolvedValue(saved);
    vi.spyOn(PdfWorkerClient.prototype, "search").mockResolvedValue({ query: "hi", matches: [] });

    const src = (name: string) => ({
      fileName: name,
      mimeType: "application/pdf",
      bytes: new Uint8Array([1, 2, 3]),
    });

    await expect(adapter.load(src("good.pdf"), {})).resolves.toEqual(validInfo);
    await expect(adapter.load(src("bad.pdf"), {})).rejects.toThrow("Corrupted PDF");
    await expect(adapter.saveDocument()).resolves.toEqual(saved);
    await expect(adapter.load(src("locked.pdf"), {})).rejects.toThrow("Password required");
    await expect(adapter.saveDocument()).resolves.toEqual(saved);
    expect(save.mock.contexts).toEqual([open.mock.contexts[0], open.mock.contexts[0]]);
    await expect(adapter.search("hi")).resolves.toEqual({ query: "hi", matches: [] });
  });

  it("#1499 lists all supported document formats in ko/en emptyHint", () => {
    for (const fmt of ["PDF", "DOCX", "XLSX", "PPTX", "HWP", "PNG", "JPG", "WebP"]) {
      expect(koMessages.ui.emptyHint).toContain(fmt);
      expect(enMessages.ui.emptyHint).toContain(fmt);
    }
  });
});
