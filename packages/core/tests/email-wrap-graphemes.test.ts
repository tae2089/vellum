import { describe, expect, it, vi } from "vitest";
import { EmailDocumentAdapter } from "../src/adapters/email-adapter.js";
import { wrapEmailLineDetailed } from "../src/adapters/email-pagination.js";

const encoder = new TextEncoder();
const family = "👩‍👩‍👧‍👦";

async function loadEmail(body: string, type = "text/plain") {
  const adapter = new EmailDocumentAdapter();
  const bytes = encoder.encode(
    `Subject: Grapheme test\r\nContent-Type: ${type}; charset=utf-8\r\n\r\n${body}`,
  );
  await adapter.load({ bytes, fileName: "graphemes.eml", mimeType: "message/rfc822" }, {});
  return adapter;
}

describe("email grapheme wrapping and search geometry (#4101)", () => {
  it.each(["é", "e\u0301"])(
    "keeps the original NFC or NFD cluster %j together at the line edge",
    (cluster) => {
      expect(wrapEmailLineDetailed(`abc${cluster}`, 4)).toEqual([
        { text: `abc${cluster}`, joinBefore: "\n" },
      ]);
    },
  );

  it("wraps around a whole emoji ZWJ cluster and counts it as one wide display unit", () => {
    expect(wrapEmailLineDetailed(`ab${family}cd`, 4)).toEqual([
      { text: `ab${family}`, joinBefore: "\n" },
      { text: "cd", joinBefore: "" },
    ]);
    expect(wrapEmailLineDetailed(`${family}x`, 1).map((line) => line.text)).toEqual([family, "x"]);
  });

  it("counts a decomposed Hangul syllable once when expanding a preformatted tab stop", async () => {
    const korean = "한\u1100\u1161";
    const adapter = await loadEmail(`<pre>${korean}\tend</pre>`, "text/html");
    const page = await adapter.getPageText(0);
    const expected = `${korean}    end`;
    const span = page.spans.at(-1);
    expect(span?.text).toBe(expected);
    expect(page.fullText.slice(span?.charStart, span?.charEnd)).toBe(expected);
    expect((await adapter.search(`${korean}    end`)).matches).toHaveLength(1);
  });

  it("keeps UTF-16 offsets and literal cross-wrap search for an NFD cluster", async () => {
    const first = "i".repeat(73) + "e\u0301";
    const body = `${first} match\nNext line`;
    const adapter = await loadEmail(body);
    const page = await adapter.getPageText(0);
    const offset = page.fullText.indexOf(body);
    expect(offset).toBeGreaterThan(0);
    expect(page.spans.slice(2)).toMatchObject([
      { text: first, charStart: offset, charEnd: offset + first.length },
      { text: "match", charStart: offset + first.length + 1, charEnd: offset + first.length + 6 },
      { text: "Next line", charStart: offset + first.length + 7, charEnd: offset + body.length },
    ]);
    const result = await adapter.search("e\u0301 match");
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]?.rects).toHaveLength(2);
  });

  it("uses grapheme advances for search geometry even when the query covers a single combining mark", async () => {
    const adapter = await loadEmail(`Ae\u0301${family}Z`);
    const page = await adapter.getPageText(0);
    const rect = page.spans.at(-1)?.rect;
    if (!rect) throw new Error("Expected a body text span");
    const match = (await adapter.search("e\u0301")).matches[0]?.rects[0];
    expect(match?.left).toBeCloseTo(rect.left + rect.width / 5, 7);
    expect(match?.width).toBeCloseTo(rect.width / 5, 7);
    expect((await adapter.search("\u0301")).matches[0]?.rects[0]).toEqual(match);
  });

  it("falls back to intact code points without a native Segmenter", () => {
    vi.stubGlobal("Intl", { ["Segmenter"]: undefined });
    try {
      expect(wrapEmailLineDetailed("😀A", 1).map((line) => line.text)).toEqual(["😀", "A"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("uses the measured canvas text width as the physical wrap limit", async () => {
    vi.stubGlobal("document", {
      createElement: () => ({
        getContext: () => ({
          font: "",
          measureText: (text: string) => ({ width: text.length * 12 }),
        }),
      }),
    });
    try {
      const adapter = await loadEmail("W".repeat(60));
      const page = await adapter.getPageText(0);
      const first = page.spans[2];
      expect(first?.text).toBe("W".repeat(Math.floor((page.pageWidth - 88) / 12)));
      expect(page.spans[3]?.text.length).toBe(60 - (first?.text.length ?? 0));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
