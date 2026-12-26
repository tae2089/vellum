import { afterEach, describe, expect, it, vi } from "vitest";
import { OfficeDocumentAdapter } from "../src/adapters/office-adapter.js";
import { VellumEngine } from "../src/engine.js";
import { REGEX_SEARCH_MS, validateRegexPattern } from "../src/regex-limits.js";
import { withRegexSession } from "../src/regex-session.js";
import type { RegexReply, RegexRequest } from "../src/worker/regex-worker.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function office() {
  const adapter = new OfficeDocumentAdapter();
  Object.assign(adapter, {
    pages: [0, 1].map((pageIndex) => ({
      pageIndex,
      blocks: [{ type: "paragraph", text: "Hello" }],
    })),
  });
  return adapter;
}

describe("shared regex limits (#1484)", () => {
  it("counts Unicode scalars and ignores escaped and literal brackets", () => {
    expect(() => validateRegexPattern("📘".repeat(256))).not.toThrow();
    expect(() => validateRegexPattern("📘".repeat(257))).toThrow(
      expect.objectContaining({ code: "REGEX_LIMIT_EXCEEDED" }),
    );
    expect(() => validateRegexPattern("\\(".repeat(13))).not.toThrow();
    expect(() => validateRegexPattern("[(]".repeat(13))).not.toThrow();
  });

  it("advances through empty Unicode matches and preserves UTF-16 ranges", async () => {
    await expect(withRegexSession(/A?/gu, (s) => s.match("📘A"))).resolves.toEqual([
      { start: 2, length: 1 },
    ]);
  });

  it("uses one deadline and scan count even after a page returns results", async () => {
    vi.useFakeTimers();
    const terminate = vi.fn();
    const scans: number[] = [];
    vi.stubGlobal(
      "Worker",
      class {
        terminate = terminate;
        onmessage!: (event: { data: RegexReply }) => void;
        postMessage({ remaining }: RegexRequest) {
          scans.push(remaining);
          if (scans.length === 1) {
            setTimeout(
              () => this.onmessage({ data: { matches: [{ start: 0, length: 5 }], scans: 2 } }),
              REGEX_SEARCH_MS - 10,
            );
          }
        }
      },
    );
    const adapter = office();
    const applyRedactions = vi.fn();
    const engine = new VellumEngine();
    Object.assign(adapter, { applyRedactions });
    Object.assign(engine, { activeAdapter: adapter });
    const job = engine.redactSearchMatches("Hello", { regex: true });
    const failed = expect(job).rejects.toMatchObject({ code: "REGEX_LIMIT_EXCEEDED" });
    await vi.advanceTimersByTimeAsync(REGEX_SEARCH_MS - 1);
    expect(scans).toEqual([200_000, 199_998]);
    expect(terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await failed;
    expect(terminate).toHaveBeenCalledTimes(1);
    expect(applyRedactions).not.toHaveBeenCalled();
    expect(engine.getEditRevision()).toBe(0);
    expect(engine.getPendingEdits()).toBeNull();
    expect((await engine.search("Hello")).matches).toHaveLength(2);
  });

  it("rejects worker failure without disclosing any partial matches", async () => {
    const terminate = vi.fn();
    const preventDefault = vi.fn();
    vi.stubGlobal(
      "Worker",
      class {
        terminate = terminate;
        onerror!: (event: { preventDefault: () => void }) => void;
        postMessage() {
          this.onerror({ preventDefault });
        }
      },
    );
    await expect(office().search("Hello", { regex: true })).rejects.toMatchObject({
      code: "SEARCH_FAILED",
    });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(terminate).toHaveBeenCalledTimes(1);
  });

  it("rejects a result from an Office document disposed during matching", async () => {
    const adapter = office();
    const result = adapter.search("Hello", { regex: true });
    adapter.dispose();
    await expect(result).rejects.toMatchObject({ code: "SEARCH_FAILED" });
  });
});
