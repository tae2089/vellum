import { describe, expect, it, vi } from "vitest";
import { VellumEngine } from "../src/engine.js";
import { detectPiiInPages } from "../src/pdf-pii-sanitize.js";
import type { DocumentAdapter, DocumentInfo } from "../src/types.js";

function makeDocInfo(): DocumentInfo {
  return {
    title: "synthetic.pdf",
    mimeType: "application/pdf",
    pageCount: 1,
    pages: [{ pageIndex: 0, width: 500, height: 800, rotation: 0 }],
    outline: [],
  };
}

function makeAdapter(overrides: Partial<DocumentAdapter> = {}): DocumentAdapter {
  return {
    id: "phase95-2-mock",
    canHandle: () => true,
    load: async () => makeDocInfo(),
    renderPage: async () => undefined,
    dispose: () => undefined,
    ...overrides,
  };
}

function medianMs(fn: () => void, runs = 5): number {
  fn(); // warm up JIT
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    fn();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return times[Math.floor(times.length / 2)] ?? 0;
}

describe("Phase 95-2 (#1421): adjacent digits separated by whitespace", () => {
  it("detects all four reported #1421 cases", () => {
    const cases: Array<{ text: string; category: "phone" | "credit-card"; expected: string[] }> = [
      {
        text: "Tel 010-1234-5678.",
        category: "phone",
        expected: ["010-1234-5678"],
      },
      {
        text: "카드 4111 1111 1111 1111 12/25",
        category: "credit-card",
        expected: ["4111 1111 1111 1111"],
      },
      {
        text: "담당자 010-1234-5678 3층",
        category: "phone",
        expected: ["010-1234-5678"],
      },
      {
        text: "010-1234-5678 010-9876-5432",
        category: "phone",
        expected: ["010-1234-5678", "010-9876-5432"],
      },
    ];

    for (const c of cases) {
      const matches = detectPiiInPages([{ pageIndex: 0, text: c.text }]);
      const got = matches.filter((m) => m.category === c.category).map((m) => m.value);
      expect(got, c.text).toEqual(c.expected);
    }
  });

  it("handles hyphenated/unspaced cards with expiry, Amex, adjacent cards, and phone+card pairs", () => {
    const text = [
      "카드1 4111-1111-1111-1111 12/25",
      "카드2 4111111111111111 12/25",
      "아멕스 3782 822463 10005 12/25",
      "연속 4111 1111 1111 1111 4242 4242 4242 4242",
      "혼합 010-1234-5678 4111 1111 1111 1111",
      "혼합2 4111-1111-1111-1111 010-1234-5678",
      "Tel 010-1234-5678. 2025",
    ].join("\n");
    const matches = detectPiiInPages([{ pageIndex: 0, text }]);
    expect(matches.filter((m) => m.category === "credit-card").map((m) => m.value)).toEqual([
      "4111-1111-1111-1111",
      "4111111111111111",
      "3782 822463 10005",
      "4111 1111 1111 1111",
      "4242 4242 4242 4242",
      "4111 1111 1111 1111",
      "4111-1111-1111-1111",
    ]);
    expect(matches.filter((m) => m.category === "phone").map((m) => m.value)).toEqual([
      "010-1234-5678",
      "010-1234-5678",
      "010-1234-5678",
    ]);
  });

  it("continues to reject longer unbroken digits, hyphen/dot extensions, and Luhn-invalid cards", () => {
    const text = [
      "unbroken 12345678901234567890",
      "embedded 41111111111111111234",
      "ext-prefix 123-010-1234-5678",
      "ext-suffix 010-1234-5678-9999",
      "ext-dot 010.1234.5678.9999",
      "ext-spaced-hyphen 010-1234-5678 - 9999",
      "invalid-card 4111 1111 1111 1112 12/25",
    ].join("\n");
    const matches = detectPiiInPages([{ pageIndex: 0, text }]);
    expect(matches).toEqual([]);
  });
});

describe("Phase 95-2 (#1325): bounded regex rules & linear overlap merge", () => {
  it("enforces RFC/ITU bounds on email and separator whitespace", () => {
    const text = [
      `${"a".repeat(65)}@example.com`,
      `alice@${"a.".repeat(130)}com`,
      `alice@example.${"a".repeat(64)}`,
      `010${" ".repeat(10)}1234${" ".repeat(10)}5678`,
      `900101${" ".repeat(10)}1234567`,
      "valid alice@example.com 010 - 1234 - 5678 900101 - 1234567",
    ].join("\n");
    const matches = detectPiiInPages([{ pageIndex: 0, text }]);
    expect(matches.map((m) => ({ category: m.category, value: m.value }))).toEqual([
      { category: "email", value: "alice@example.com" },
      { category: "phone", value: "010 - 1234 - 5678" },
      { category: "kr-rrn", value: "900101 - 1234567" },
    ]);
  });

  it("preserves priority order and sorted output when spans overlap across categories", () => {
    const text = "XX900101-1234567YY 010-1234-5678 123-45-6789";
    const matches = detectPiiInPages([{ pageIndex: 0, text }], {
      customPatterns: [
        { label: "earlier-overlap", pattern: /XX900101-1234/g },
        { label: "inner-overlap", pattern: /1234-5678/g },
        { label: "straddle-overlap", pattern: /5678 123-45/g },
        { label: "disjoint", pattern: /YY/g },
      ],
    });
    expect(matches.map((m) => ({ category: m.category, label: m.label, value: m.value }))).toEqual([
      { category: "kr-rrn", label: undefined, value: "900101-1234567" },
      { category: "custom", label: "disjoint", value: "YY" },
      { category: "phone", label: undefined, value: "010-1234-5678" },
      { category: "ssn", label: undefined, value: "123-45-6789" },
    ]);
    for (let i = 1; i < matches.length; i++) {
      expect(matches[i]?.startOffset).toBeGreaterThanOrEqual(matches[i - 1]?.endOffset ?? 0);
    }
  });

  it("scales linearly on dense matches without quadratic overlap comparisons", () => {
    const makeDenseText = (count: number) =>
      Array.from({ length: count }, (_, i) => {
        const tail = String(i % 10000).padStart(4, "0");
        return `user${i}@example.com 010-1234-${tail}`;
      }).join("\n");

    const oneX = makeDenseText(1500);
    const twoX = makeDenseText(3000);
    let count1 = 0;
    let count2 = 0;
    const t1 = medianMs(() => {
      count1 = detectPiiInPages([{ pageIndex: 0, text: oneX }]).length;
    });
    const t2 = medianMs(() => {
      count2 = detectPiiInPages([{ pageIndex: 0, text: twoX }]).length;
    });
    expect(count1).toBe(3000);
    expect(count2).toBe(6000);
    // O(n^2) produces ~4x here; O(n) stays near ~2x (use generous CI margin).
    expect(t2 / Math.max(t1, 0.1)).toBeLessThan(3.2);
  });

  it("handles adversarial long whitespace and email-like runs linearly", () => {
    const buildAdversarial = (n: number) =>
      `010${" ".repeat(n)}X 900101${" ".repeat(n)}X a@${"a.".repeat(Math.floor(n / 2))}1`;
    const t1 = medianMs(() => {
      expect(detectPiiInPages([{ pageIndex: 0, text: buildAdversarial(20_000) }])).toEqual([]);
    });
    const t2 = medianMs(() => {
      expect(detectPiiInPages([{ pageIndex: 0, text: buildAdversarial(40_000) }])).toEqual([]);
    });
    expect(t2).toBeLessThan(250);
    expect(t2 / Math.max(t1, 0.5)).toBeLessThan(3.5);
  });
});

describe("Phase 95-2 (#1439): redactSearchMatches dirty flag parity", () => {
  it("marks document dirty when redactSearchMatches adds redaction marks", async () => {
    const applyRedactions = vi.fn(async () => ({
      pagesModified: 1,
      removedObjects: 2,
      appliedRegions: 1,
    }));
    const engine = new VellumEngine({
      adapters: [
        makeAdapter({
          search: async (query) => ({
            query,
            matches:
              query === "secret"
                ? [{ pageIndex: 0, rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.05 }] }]
                : [],
          }),
          applyRedactions,
        }),
      ],
    });
    await engine.load(new Uint8Array([1]));
    expect(engine.isDocumentDirty()).toBe(false);

    const miss = await engine.redactSearchMatches("missing");
    expect(miss).toEqual({ pagesModified: 0, removedObjects: 0, appliedRegions: 0 });
    expect(engine.isDocumentDirty()).toBe(false);
    expect(applyRedactions).not.toHaveBeenCalled();

    const hit = await engine.redactSearchMatches("secret");
    expect(hit.appliedRegions).toBe(1);
    expect(engine.isDocumentDirty()).toBe(true);
    expect(applyRedactions).toHaveBeenCalledTimes(1);

    // Subsequent zero-match search leaves dirty unchanged (true).
    const missAfter = await engine.redactSearchMatches("missing");
    expect(missAfter).toEqual({ pagesModified: 0, removedObjects: 0, appliedRegions: 0 });
    expect(engine.isDocumentDirty()).toBe(true);
  });

  it("matches applyRedactions dirty semantics when adapter reports zero vs non-zero changes", async () => {
    const results = [
      { pagesModified: 0, removedObjects: 0, appliedRegions: 0 },
      { pagesModified: 0, removedObjects: 1, appliedRegions: 1 },
      { pagesModified: 1, removedObjects: 0, appliedRegions: 0 },
    ];
    let idx = 0;
    const engine = new VellumEngine({
      adapters: [
        makeAdapter({
          search: async (query) => ({
            query,
            matches: [{ pageIndex: 0, rects: [{ left: 0.1, top: 0.1, width: 0.2, height: 0.05 }] }],
          }),
          applyRedactions: async () =>
            results[idx++] ?? { pagesModified: 0, removedObjects: 0, appliedRegions: 0 },
        }),
      ],
    });

    await engine.load(new Uint8Array([1]));
    await engine.redactSearchMatches("token");
    expect(engine.isDocumentDirty()).toBe(false);

    await engine.redactSearchMatches("token");
    expect(engine.isDocumentDirty()).toBe(true);

    await engine.load(new Uint8Array([1]));
    expect(engine.isDocumentDirty()).toBe(false);
    await engine.redactSearchMatches("token");
    expect(engine.isDocumentDirty()).toBe(true);
  });
});
