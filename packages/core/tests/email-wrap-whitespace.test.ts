import { describe, expect, it } from "vitest";
import { EmailDocumentAdapter } from "../src/adapters/email-adapter.js";
import { wrapEmailLineDetailed } from "../src/adapters/email-pagination.js";

describe("email whitespace at automatic wrap boundaries (#4092)", () => {
  it("consumes the overflowing separator once and fits the next complete word", () => {
    expect(wrapEmailLineDetailed("abcd efgh", 4)).toEqual([
      { text: "abcd", joinBefore: "\n" },
      { text: "efgh", joinBefore: " " },
    ]);
  });

  it("still backs up to a separator already inside the current line", () => {
    expect(wrapEmailLineDetailed("abc de", 4)).toEqual([
      { text: "abc", joinBefore: "\n" },
      { text: "de", joinBefore: " " },
    ]);
  });

  it.each(["ab  cdef", "abcd   efgh", "abcd\tefgh", "abc\u00a0def", "ab😀 cd", "abcdefghi"])(
    "keeps the original text when reconstructing %j",
    (text) => {
      const wrapped = wrapEmailLineDetailed(text, 4);
      expect(
        wrapped
          .map(({ text, joinBefore }, index) => (index === 0 ? "" : joinBefore) + text)
          .join(""),
      ).toBe(text);
    },
  );

  it("retains a trailing boundary separator without adding a display line", () => {
    expect(wrapEmailLineDetailed("abcd ", 4)).toEqual([{ text: "abcd ", joinBefore: "\n" }]);
  });

  it("preserves exact text offsets and highlights a search match across the default wrap", async () => {
    const subject = "Email wrap test";
    const prefix = "x".repeat(70);
    const body = `${prefix}abcd efgh\nNext line`;
    const bytes = new TextEncoder().encode(
      `Subject: ${subject}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}`,
    );
    const adapter = new EmailDocumentAdapter();
    await adapter.load({ bytes, fileName: "wrapped.eml", mimeType: "message/rfc822" }, {});
    const page = await adapter.getPageText(0);
    const headers = `Subject: ${subject}\n---\n`;
    const bodyStart = headers.length;
    const secondLineStart = bodyStart + prefix.length + "abcd ".length;

    expect(page.fullText).toBe(headers + body);
    expect(page.spans.slice(2)).toMatchObject([
      { text: prefix + "abcd", charStart: bodyStart, charEnd: secondLineStart - 1 },
      { text: "efgh", charStart: secondLineStart, charEnd: secondLineStart + 4 },
      { text: "Next line", charStart: secondLineStart + 5, charEnd: headers.length + body.length },
    ]);
    const result = await adapter.search("abcd efgh");
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]?.rects).toHaveLength(2);
    expect((await adapter.search("abcd  efgh")).matches).toHaveLength(0);
  });
});
