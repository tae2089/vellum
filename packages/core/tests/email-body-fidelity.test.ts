import { describe, expect, it } from "vitest";
import { EmailDocumentAdapter, parseEmailBytes } from "../src/adapters/email-adapter.js";

function eml(...lines: string[]): Uint8Array {
  return new TextEncoder().encode(lines.join("\r\n"));
}

function alternative(...parts: string[][]): Uint8Array {
  return eml(
    "Subject: Demo",
    "Content-Type: multipart/alternative; boundary=Part",
    "",
    ...parts.flatMap((part) => ["--Part", ...part]),
    "--Part--",
    "",
  );
}

async function searchCount(bytes: Uint8Array, query: string): Promise<number> {
  const adapter = new EmailDocumentAdapter();
  await adapter.load({ bytes, fileName: "mail.eml", mimeType: "message/rfc822" }, {});
  return (await adapter.search(query)).matches.length;
}

describe("EML with a UTF-8 byte order mark", () => {
  it.each([
    ["Subject: Schedule", "From: QA <qa@example.org>"],
    ["From: QA <qa@example.org>", "Subject: Schedule"],
  ])("keeps the first header %s (#2524)", (...headers) => {
    const parsed = parseEmailBytes(eml(`\ufeff${headers[0]}`, headers[1] ?? "", "", "Meeting"));
    expect(parsed.subject).toBe("Schedule");
    expect(parsed.from).toBe("QA <qa@example.org>");
    expect(parsed.bodyText).toBe("Meeting");
  });
});

describe("EML multipart/digest", () => {
  const digest = (...partHeaders: string[]) =>
    eml(
      "Subject: Daily",
      "Content-Type: multipart/digest; boundary=part",
      "",
      "--part",
      ...partHeaders,
      "",
      "Subject: One",
      "From: list@example.org",
      "",
      "Message One",
      "--part",
      ...partHeaders,
      "",
      "Subject: Two",
      "",
      "Message Two",
      "--part--",
    );

  it("treats untyped parts as message/rfc822 (#2525)", async () => {
    const parsed = parseEmailBytes(digest());
    expect(parsed.attachments.map((a) => a.filename)).toEqual(["One.eml", "Two.eml"]);
    expect(parsed).toEqual(parseEmailBytes(digest("Content-Type: message/rfc822")));
    expect(await searchCount(digest(), "Subject:")).toBe(1);
  });

  it("keeps an explicit part type inside a digest (#2525)", () => {
    const parsed = parseEmailBytes(digest("Content-Type: text/plain"));
    expect(parsed.attachments).toEqual([]);
    expect(parsed.bodyText).toContain("Message One");
  });
});

describe("EML subject-derived attachment names (#4103)", () => {
  const prefix = "a".repeat(79);
  it.each([
    [`${prefix}😀`, `${prefix}.eml`],
    [`${prefix}e\u0301`, `${prefix}.eml`],
    [`${"a".repeat(78)}🇰🇷`, `${"a".repeat(78)}.eml`],
    [`${"a".repeat(78)}😀`, `${"a".repeat(78)}😀.eml`],
    ["Forwarded: notes.EML", "Forwarded_ notes.EML"],
  ])("uses a complete subject prefix and keeps the .eml suffix for %s", (subject, filename) => {
    const subjectWord = `=?UTF-8?B?${Buffer.from(subject, "utf8").toString("base64")}?=`;
    const parsed = parseEmailBytes(
      eml(
        "Subject: Forwarded",
        "Content-Type: multipart/mixed; boundary=part",
        "",
        "--part",
        "Content-Type: message/rfc822",
        "",
        `Subject: ${subjectWord}`,
        "",
        "Nested text",
        "--part--",
      ),
    );
    expect(parsed.attachments.map((file) => file.filename)).toEqual([filename]);
  });
});

describe("EML content disposition", () => {
  const withDisposition = (disposition: string) =>
    eml(
      "Content-Type: multipart/mixed; boundary=Part",
      "",
      "--Part",
      "",
      "Edition One",
      "--Part",
      "Content-Type: text/plain",
      `Content-Disposition: ${disposition}`,
      "",
      "Inline review",
      "--Part--",
    );

  it.each(["attachment.txt", "review.txt"])("shows an inline part named %s (#2503)", (name) => {
    const parsed = parseEmailBytes(withDisposition(`inline; filename="${name}"`));
    expect(parsed.attachments.map((a) => a.filename)).toEqual([name]);
    expect(parsed.bodyText).toContain("Inline review");
  });

  it.each(["attachment", 'ATTACHMENT; filename="a.txt"', 'attachment filename="a.txt"'])(
    "keeps %s out of the body (#2503)",
    (disposition) => {
      const parsed = parseEmailBytes(withDisposition(disposition));
      expect(parsed.attachments).toHaveLength(1);
      expect(parsed.bodyText).toBe("Edition One");
    },
  );
});

describe("EML multipart/alternative", () => {
  const html = ["Content-Type: text/html", "", "<p>Edition Two</p>"];

  it("shows one version when the plain text mentions text/html (#2504)", async () => {
    const bytes = alternative(["Content-Type: text/plain", "", "Edition One text/html"], html);
    expect(parseEmailBytes(bytes).bodyText).toBe("Edition One text/html");
    expect(await searchCount(bytes, "Edition")).toBe(1);
  });

  it("falls back to HTML when the plain text is blank (#2504)", () => {
    expect(parseEmailBytes(alternative(["", "  "], html)).bodyText).toBe("Edition Two");
  });

  it("shows one version when a nested part is also an alternative (#2504)", () => {
    const nested = [
      "Content-Type: multipart/alternative; boundary=Inner",
      "",
      "--Inner",
      "",
      "Edition Nested",
      "--Inner",
      ...html,
      "--Inner--",
    ];
    const text = parseEmailBytes(alternative(["", "Edition One"], nested)).bodyText;
    expect(text.match(/Edition/g)).toHaveLength(1);
  });
});

describe("EML format=flowed text", () => {
  const flowed = (params: string, ...body: string[]) =>
    eml(`Content-Type: text/plain; charset=utf-8${params}`, "", ...body, "");
  const text = (params: string, ...body: string[]) =>
    parseEmailBytes(flowed(params, ...body)).bodyText;

  it("joins soft breaks and deletes the space with delsp=yes (#2477)", async () => {
    const bytes = flowed("; format=flowed; delsp=yes", "This senten ", "ce flows.");
    expect(parseEmailBytes(bytes).bodyText).toBe("This sentence flows.");
    expect(await searchCount(bytes, "sentence")).toBe(1);
  });

  it("keeps the space without delsp and keeps hard breaks (#2477)", () => {
    expect(text("; format=Flowed", "One ", "two.", "", "Three")).toBe("One two.\n\nThree");
  });

  it("leaves text without format=flowed alone (#2477)", () => {
    expect(text("", "One ", " two")).toBe("One \r\n two");
  });

  it("joins only lines of the same quote depth (#2477)", () => {
    expect(text("; format=flowed", "> One ", "> two ", ">> deep ", "reply ", "end")).toBe(
      "> One two \n>> deep \nreply end",
    );
  });

  it("removes space stuffing and never joins the signature separator (#2477)", () => {
    expect(text("; format=flowed", "Bye ", "-- ", "Kim", " From here", " > not quoted")).toBe(
      "Bye \n-- \nKim\nFrom here\n> not quoted",
    );
  });
});
