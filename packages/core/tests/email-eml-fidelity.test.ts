import { describe, expect, it } from "vitest";
import { paginateEmailLines, parseEmailBytes } from "../src/adapters/email-parser.js";
import { detectMsgHtmlCharset } from "../src/adapters/msg-text.js";

function eml(...lines: string[]): Uint8Array {
  return Uint8Array.from(lines.join("\r\n"), (ch) => ch.charCodeAt(0));
}

function emlWithAttachment(headers: string[], body: string[] = ["abc"]): Uint8Array {
  return eml(
    "Subject: Demo",
    "Content-Type: multipart/mixed; boundary=Part",
    "",
    "--Part",
    "Content-Type: text/plain",
    "",
    "Main body",
    "--Part",
    ...headers,
    "",
    ...body,
    "--Part--",
    "",
  );
}

function attachmentNames(bytes: Uint8Array): string[] {
  return parseEmailBytes(bytes).attachments.map((a) => a.filename);
}

describe("EML attachment names", () => {
  it("unescapes quoted pairs in a quoted filename (#2540)", () => {
    const disposition = String.raw`Content-Disposition: attachment; filename="Plan \"A\".txt"; size=3`;
    expect(attachmentNames(emlWithAttachment([disposition]))).toEqual(['Plan "A".txt']);
  });

  it("unescapes quoted pairs in RFC 2231 continuations (#2540)", () => {
    const disposition = String.raw`Content-Disposition: attachment; filename*0="Plan \"A;"; filename*1="B\".txt"`;
    expect(attachmentNames(emlWithAttachment([disposition]))).toEqual(['Plan "A;B".txt']);
  });

  it("keeps backslashes that do not escape a quote or backslash (#2540)", () => {
    const disposition = String.raw`Content-Disposition: attachment; filename="C:\docs\a.txt"`;
    expect(attachmentNames(emlWithAttachment([disposition]))).toEqual([String.raw`C:\docs\a.txt`]);
  });

  it("prefers the disposition filename over an extended content-type name (#2541)", () => {
    const type = "Content-Type: application/octet-stream; name*=UTF-8''old.txt";
    expect(
      attachmentNames(
        emlWithAttachment([type, 'Content-Disposition: attachment; filename="final.txt"']),
      ),
    ).toEqual(["final.txt"]);
    expect(attachmentNames(emlWithAttachment([type, "Content-Disposition: attachment"]))).toEqual([
      "old.txt",
    ]);
  });
});

describe("EML encoded words", () => {
  it("ignores the RFC 2231 language suffix of the charset (#2543)", () => {
    const word = "=?EUC-KR*ko?B?w+K8riDIrsDO?=";
    const parsed = parseEmailBytes(
      eml(`Subject: ${word}`, `From: ${word} <demo@example.org>`, "", "Review"),
    );
    expect(parsed.subject).toBe("출석 확인");
    expect(parsed.from).toBe("출석 확인 <demo@example.org>");
  });
});

describe("EML multipart structure", () => {
  it("lists a multipart declared as an attachment without merging its text (#2542)", () => {
    const parsed = parseEmailBytes(
      emlWithAttachment(
        [
          "Content-Type: multipart/mixed; boundary=B",
          'Content-Disposition: attachment; filename="packet.mime"',
        ],
        ["--B", "Content-Type: text/plain", "", "Inside packet", "--B--"],
      ),
    );
    expect(parsed.bodyText).toBe("Main body");
    expect(parsed.attachments).toMatchObject([
      { filename: "packet.mime", contentType: "multipart/mixed" },
    ]);
  });

  it("keeps an inline nested multipart in the body (#2542)", () => {
    const parsed = parseEmailBytes(
      emlWithAttachment(
        [
          "Content-Type: multipart/mixed; boundary=B",
          'Content-Disposition: inline; filename="attachment.mime"',
        ],
        ["--B", "Content-Type: text/plain", "", "Inside packet", "--B--"],
      ),
    );
    expect(parsed.bodyText).toBe("Main body\n\nInside packet");
    expect(parsed.attachments).toEqual([]);
  });

  it.each([
    ["7bit", ["abc", ""], 5],
    ["7bit", ["abc", "", ""], 7],
    ["7bit", ["abc"], 3],
    ["base64", ["YWJjDQo="], 5],
    ["quoted-printable", ["abc=0D=0A"], 5],
  ])("counts trailing newlines of a %s attachment %j as %i bytes (#2563)", (te, body, size) => {
    const parsed = parseEmailBytes(
      emlWithAttachment(
        [
          "Content-Type: application/octet-stream",
          "Content-Disposition: attachment; filename=lines.txt",
          `Content-Transfer-Encoding: ${te}`,
        ],
        body,
      ),
    );
    expect(parsed.attachments[0]?.size).toBe(size);
  });

  const related = (start: string) =>
    eml(
      "Subject: Review",
      `Content-Type: multipart/related; type="text/html"; ${start}boundary=Part`,
      "",
      "--Part",
      "Content-Type: text/html",
      "Content-ID: <blue@example.org>",
      "",
      "<p>blue section</p>",
      "--Part",
      "Content-Type: text/html",
      "Content-ID: <green@example.org>",
      "",
      "<p>green section</p>",
      "--Part--",
    );

  it.each(["blue", "green"])("uses the %s start part as the related root (#2565)", (color) => {
    const parsed = parseEmailBytes(related(`start="<${color}@example.org>"; `));
    expect(parsed.bodyText).toBe(`${color} section`);
    // The other part is not shown in the body, but its presence is not hidden.
    expect(parsed.attachments).toMatchObject([{ contentType: "text/html" }]);
  });

  it("keeps every text part when start matches nothing (#2565)", () => {
    const parsed = parseEmailBytes(related('start="<missing@example.org>"; '));
    expect(parsed.bodyText).toBe("blue section\n\ngreen section");
  });
});

describe("Email body decoding", () => {
  // "회의" in EUC-KR.
  const hangul = String.fromCharCode(0xc8, 0xb8, 0xc0, 0xc7);

  it.each([
    '<meta charset = "euc-kr">',
    "<meta charset\n=\neuc-kr>",
    '<meta http-equiv="Content-Type" content="text/html; charset = euc-kr">',
    '<meta name="charset" content="x"><meta charset="euc-kr">',
  ])("detects the charset declared by %j (#2566)", (meta) => {
    const html = `<html><head>${meta}</head><body><p>${hangul}</p></body></html>`;
    const parsed = parseEmailBytes(eml("Subject: Demo", "Content-Type: text/html", "", html));
    expect(parsed.bodyText).toBe("회의");
    expect(detectMsgHtmlCharset(eml(html), "windows-1252")).toBe("euc-kr");
  });

  it.each([
    "<!-- <meta charset=windows-1252> --><meta charset=utf-8>",
    '<meta data-charset="euc-kr" charset="utf-8">',
    '<meta name="description" content="charset=euc-kr"><meta charset=utf-8>',
    "<meta.other charset=euc-kr><meta charset=utf-8>",
    '<div title="<meta charset=euc-kr>"></div><meta charset=utf-8>',
    '<meta title="X > Y" charset=utf-8>',
    '<meta content="text/html; note=one>two; charset = utf-8" http-equiv="Content-Type">',
  ])("reads only an actual charset declaration in %j (#4130)", (head) => {
    const body = "<p>회의록</p>";
    const html = `<html><head>${head}</head><body>${body}</body></html>`;
    expect(detectMsgHtmlCharset(new TextEncoder().encode(html), "windows-1252")).toBe("utf-8");
  });

  it("keeps the fallback for unterminated comments and tags past the 2048-byte scan limit (#4130)", () => {
    const encode = (html: string) => new TextEncoder().encode(html);
    const meta = "<meta charset=utf-8>";
    expect(detectMsgHtmlCharset(encode(`<!-- ${meta}`), "windows-1252")).toBe("windows-1252");
    expect(
      detectMsgHtmlCharset(encode(" ".repeat(2048 - meta.length) + meta), "windows-1252"),
    ).toBe("utf-8");
    expect(
      detectMsgHtmlCharset(encode(" ".repeat(2049 - meta.length) + meta), "windows-1252"),
    ).toBe("windows-1252");
  });

  it("breaks plain text lines at lone CR, LF and CRLF once each (#2567)", () => {
    const body = btoa("Opening\rSecond line\nThird line\r\nFourth line");
    const parsed = parseEmailBytes(
      eml("Subject: Order", "Content-Transfer-Encoding: base64", "", body),
    );
    const lines = paginateEmailLines(parsed, 50).flat();
    expect(lines.slice(lines.indexOf("---") + 1)).toEqual([
      "Opening",
      "Second line",
      "Third line",
      "Fourth line",
    ]);
  });
});
